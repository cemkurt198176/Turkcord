"""Verify the shared playlist over two real local Windows voice clients, with no external player."""
import argparse
from contextlib import ExitStack
import importlib.util
import json
import os
from pathlib import Path
import secrets
import shutil
import tempfile


spec = importlib.util.spec_from_file_location('room_qa', Path(__file__).with_name('Test-SharedWhiteboard.py'))
room = importlib.util.module_from_spec(spec)
spec.loader.exec_module(room)
qa = room.qa


def offline_player(exe, destination):
    """Only copy application files. The temporary main process has no YouTube or browser access."""
    shutil.copytree(exe.parent / 'resources', destination / 'resources')
    shutil.copytree(exe.parent / 'locales', destination / 'locales')
    for path in exe.parent.iterdir():
        if path.is_file() and (path == exe or path.suffix in {'.dll', '.pak', '.bin', '.dat', '.json'}):
            shutil.copyfile(path, destination / path.name)
    bot = destination / 'resources/app/wolfjam.cjs'
    assert bot.is_file(), 'This package is missing WolfJam'
    bot.write_text("""module.exports = () => ({
        title: async id => 'Fixture ' + id,
        open: () => { throw Error('A queued track must not start playback'); },
        stop: () => {}, dismiss: async () => true, disable: async () => true, sample: async () => null,
    });""", encoding='utf-8')
    return destination / exe.name


def queue(window, video):
    window.js("""(video=>{
        const form=document.querySelector('.wj-dialog form');
        const input=form.querySelector('input'); input.value='https://www.youtube.com/watch?v='+video;
        input.dispatchEvent(new Event('input',{bubbles:true})); form.requestSubmit();
    })(VIDEO)""".replace('VIDEO', json.dumps(video)))


def expect_queue(windows, expected):
    for window in windows:
        window.wait("""JSON.stringify(Array.from(document.querySelectorAll('.wj-playlist ol li'),
            row=>row.dataset.id)) === EXPECTED""".replace('EXPECTED', json.dumps(json.dumps(expected, separators=(',', ':')))))
        for video in expected:
            window.wait("document.querySelector('.wj-playlist [data-id=" + json.dumps(video) +
                        "] .wj-song')?.textContent === " + json.dumps('Fixture ' + video))


def audio_packets(window):
    return window.js("""(async()=>{
        const pc=qaBoardLinks.find(p=>p.connectionState==='connected');
        if(!pc)return 0;
        const stats=[...(await pc.getStats()).values()];
        return stats.find(row=>row.type==='inbound-rtp' && row.kind==='audio' && row.packetsReceived)?.packetsReceived || 0;
    })()""")


def verify(exe):
    with tempfile.TemporaryDirectory(prefix='turkcord-wolfjam-room-') as scratch, ExitStack() as stack:
        root = Path(scratch)
        instrumented = offline_player(exe, root / 'app')
        password = secrets.token_urlsafe(27)
        clients = [stack.enter_context(qa.opened(instrumented, root / name, name, password))
                   for name in ('jam.owner', 'jam.guest')]
        voice = room.voice_room(clients[0], clients[1:])
        for window in clients:
            # Only local ICE candidates are needed. Both physical devices and
            # the YouTube transport are replaced; the room and RTC data path are real.
            window.js("""{const Native=RTCPeerConnection;
                globalThis.RTCPeerConnection=class extends Native{
                    constructor(config,...rest){super({...config,iceServers:[]},...rest)}
                };}""")
            room.join(window, voice)
        before = [qa.eventually(lambda: audio_packets(window), 'incoming synthetic audio') for window in clients]
        for window in clients:
            room.click(window, '.call-dock [aria-label=WolfJam]')
            window.wait("document.querySelector('.wj-dialog')?.open")
            window.wait("document.querySelectorAll('.wj-people [role=listitem]').length===2")
        tracks = ['TcQaJam0001', 'TcQaJam0002']
        queue(clients[0], tracks[0])
        expect_queue(clients, tracks[:1])
        queue(clients[1], tracks[1])
        expect_queue(clients, tracks)
        assert all(w.js("!document.querySelector('.wj-roster').hidden") for w in clients)
        print('PASS two independent voice-room clients queued from both sides and displayed the same ordered playlist')
        room.click(clients[1], '.wj-dismiss')
        expect_queue(clients, [])
        for i, window in enumerate(clients):
            window.wait("document.querySelector('.wj-roster').hidden")
            qa.eventually(lambda: audio_packets(window) > before[i], 'voice still receiving audio after dismiss')
        print('PASS both clients removed the bot and continued to receive synthetic voice over WebRTC')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--exe', type=Path, default=qa.qa.DEFAULT_EXE)
    os.environ['TURKCORD_RELAY_MODE'] = 'disabled'
    verify(parser.parse_args().exe.resolve())
