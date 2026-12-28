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
import time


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
    bot.write_text("""module.exports = () => {
        const path=require('node:path'), fs=require('node:fs');
        const dir=require('electron').app.getPath('userData');
        const outlier=path.join(dir,'qa-outlier');
        const gap=path.join(dir,'qa-interruption');
        let anchor, offset, first=true, gapAt;
        return {reset(){},show(){return true;},open(id,seconds){
            offset=first && fs.existsSync(outlier) ? 2 : seconds+(first ? 12 : 0);
            first=false;anchor=Date.now();
            fs.appendFileSync(path.join(dir,'wolfjam-qa-events'),'open '+seconds+'\\n');
        },stop(){anchor=null;},sample(){
            if (!anchor) return null;
            if (fs.existsSync(gap)) {
                if (!gapAt) gapAt=Date.now();
                return {mode:'waiting'};
            }
            if (gapAt) {anchor+=Date.now()-gapAt;gapAt=null;}
            return {mode:'playing',duration:180,time:offset+(Date.now()-anchor)/1000,sourceAgeMs:0};

        }};
    };""", encoding='utf-8')
    return destination / exe.name


def queue(window, video):
    window.js("""(video=>{
        const form=document.querySelector('.wj-queue-form');
        const input=form.querySelector('input'); input.value='https://www.youtube.com/watch?v='+video;
        input.dispatchEvent(new Event('input',{bubbles:true})); form.requestSubmit();
    })(VIDEO)""".replace('VIDEO', json.dumps(video)))


def expect_queue(windows, expected):
    for window in windows:
        window.wait("""JSON.stringify(Array.from(document.querySelectorAll('.wj-playlist ol li'),
            row=>row.dataset.id)) === EXPECTED""".replace('EXPECTED', json.dumps(json.dumps(expected, separators=(',', ':')))))
        for video in expected:
            window.wait("document.querySelector('.wj-playlist [data-id=" + json.dumps(video) +
                        "] .wj-song')?.textContent === " + json.dumps(video))


def audio_packets(window):
    return window.js("""(async()=>{
        const pc=qaBoardLinks.find(p=>p.connectionState==='connected');
        if(!pc)return 0;
        const stats=[...(await pc.getStats()).values()];
        return stats.find(row=>row.type==='inbound-rtp' && row.kind==='audio' && row.packetsReceived)?.packetsReceived || 0;
    })()""")


def verify(exe, majority=False, simultaneous=False):
    with tempfile.TemporaryDirectory(prefix='turkcord-wolfjam-room-') as scratch, ExitStack() as stack:
        root = Path(scratch)
        instrumented = offline_player(exe, root / 'app')
        password = secrets.token_urlsafe(27)
        clients = [stack.enter_context(qa.opened(instrumented, root / name, name, password))
                   for name in (('jam.owner','jam.guest','jam.third') if majority or simultaneous else ('jam.owner','jam.guest'))]
        if majority: (root/'jam.third'/'qa-outlier').touch()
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
            window.wait("document.querySelectorAll('.wj-people [role=listitem]').length===" + str(len(clients)))
        tracks = ['TcQaJam0001', 'TcQaJam0002']
        queue(clients[0], tracks[0])
        expect_queue(clients, tracks[:1])
        queue(clients[1], tracks[1])
        expect_queue(clients, tracks)
        assert all(w.js("!document.querySelector('.wj-roster').hidden") for w in clients)
        print(f'PASS {len(clients)} independent voice clients displayed the same ordered playlist')
        room.click(clients[0], '.wj-start')
        for window in clients:
            room.click(window,'.wj-toggle')
            window.wait("!document.querySelector('.wj-recovery').hidden")
        if majority:
            def opens(name):
                return (root/name/'wolfjam-qa-events').read_text(encoding='utf-8').splitlines()
            qa.eventually(lambda: len(opens('jam.third'))==2,'minority device navigates to the matching majority')
            assert len(opens('jam.owner'))==len(opens('jam.guest'))==1
            assert float(opens('jam.third')[-1].split()[1])>=12
            print('PASS three connected clients with synthetic timelines: only the outlier reopened at the majority time')
            room.click(clients[0],'.wj-dismiss')
            return
        def count_opens(name):
            return len((root/name/'wolfjam-qa-events').read_text(encoding='utf-8').splitlines())
        for client in clients:
            client.wait("Array.from(document.querySelectorAll('.wj-detail')).every(n=>/^\\d+:/.test(n.textContent))")
            assert not client.js("Boolean(document.querySelector('.wj-ad'))")
        delayed=['jam.guest','jam.third'] if simultaneous else ['jam.guest']
        for name in delayed: (root/name/'qa-interruption').touch()
        time.sleep(5)
        (root/delayed[0]/'qa-interruption').unlink()
        if simultaneous:
            time.sleep(5)
            assert all(count_opens(name)==1 for name in delayed), 'a listener reloaded before everyone returned'
            (root/delayed[1]/'qa-interruption').unlink()
        for name in delayed:
            qa.eventually(lambda: count_opens(name)==2,'automatic rejoin after song timing resumes: '+name)
        time.sleep(3)
        assert count_opens('jam.owner')==1 and all(count_opens(name)==2 for name in delayed)
        print('PASS automatic catch-up after simulated interruptions: each returning browser reopened once; the uninterrupted browser stayed open')
        room.click(clients[1],'.wj-transport')
        for window in clients:
            window.wait("document.querySelector('.wj-transport').getAttribute('aria-pressed')==='true'")
            window.wait("document.querySelector('.wj-recovery').hidden")
        room.click(clients[0],'.wj-transport')
        for window in clients:
            window.wait("!document.querySelector('.wj-recovery').hidden")
        room.click(clients[1],'.wj-next')
        expect_queue(clients,[])
        room.click(clients[0],'.wj-finish')
        for window in clients: window.wait("document.querySelector('.wj-recovery').hidden")
        print('PASS room pause, resume, skip and finish after automatic recovery')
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
    parser.add_argument('--majority',action='store_true')
    parser.add_argument('--simultaneous',action='store_true')
    options=parser.parse_args()
    verify(options.exe.resolve(),options.majority,options.simultaneous)
