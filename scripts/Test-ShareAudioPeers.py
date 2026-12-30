"""Verify decoded voice and screen-share audio in a space voice channel and a direct call.

The normal source picker shares generated canvas frames. A synthetic PCM reader
supplies the production share-sound worklet. No desktop, microphone or camera is read.
"""
import argparse
from contextlib import ExitStack
import importlib.util
import json
import os
from pathlib import Path
import secrets
import tempfile
import time

from share_audio_fixture import synthetic_package


HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("peers", HERE / "Test-EmbeddedPeers.py")
qa = importlib.util.module_from_spec(spec)
spec.loader.exec_module(qa)

SETUP = """(async voiceHz => {
  const runtime = await import('./peer-runtime.js');
  const { call, endCall, toggleMute } = await import('./calls.js');
  const { updateMediaPreferences } = await import('./media-engine.js');
  updateMediaPreferences({ profile: 'studio', streamDucking: false });
  const ctx = new AudioContext({ sampleRate: 48000, sinkId: { type: 'none' } });
  await ctx.resume();
  const native = RTCPeerConnection;
  const links = [];
  const audioPlayers = [], NativeAudio = Audio;
  globalThis.Audio = new Proxy(NativeAudio, {
    construct(target, args) {
      const player = new target(...args);
      audioPlayers.push(player);
      return player;
    }
  });
  globalThis.RTCPeerConnection = class extends native {
    constructor(...args) { super(...args); links.push(this); }
  };
  navigator.mediaDevices.getUserMedia = async options => {
    if (!options.audio || options.video) throw Error('Expected only a synthetic microphone');
    const oscillator = ctx.createOscillator(), gain = ctx.createGain();
    const output = ctx.createMediaStreamDestination();
    oscillator.frequency.value = voiceHz;
    gain.gain.value = 0.18;
    oscillator.connect(gain).connect(output);
    oscillator.start();
    return output.stream;
  };
  navigator.mediaDevices.getDisplayMedia = async options => {
    if (options.audio) throw Error('Unexpected request for broad desktop audio');
    const canvas = document.createElement('canvas');
    canvas.width = 320; canvas.height = 180;
    const brush = canvas.getContext('2d');
    let frame = 0;
    const draw = () => {
      brush.fillStyle = '#303d52'; brush.fillRect(0, 0, 320, 180);
      brush.fillStyle = '#a0d4c2'; brush.fillRect((frame++ % 300), 80, 20, 20);
    };
    draw(); const timer = setInterval(draw, 100);
    const stream = canvas.captureStream(10);
    stream.getVideoTracks()[0].addEventListener('ended', () => clearInterval(timer));
    return stream;
  };
  const session = () => links.find(pc => pc.connectionState === 'connected' &&
    pc.getTransceivers().length === 4);
  const sinks = new Map(), frequencies = [523, 997, 733, 1663];
  const levels = async lane => {
    const pc = session();
    if (!pc) return null;
    const receiver = pc.getTransceivers()[lane === 'voice' ? 0 : 3].receiver;
    if (!sinks.has(receiver)) {
      const source = ctx.createMediaStreamSource(new MediaStream([receiver.track]));
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 4096; analyser.smoothingTimeConstant = 0;
      const silent = ctx.createGain(); silent.gain.value = 0;
      source.connect(analyser).connect(silent).connect(ctx.destination);
      sinks.set(receiver, { source, analyser, silent });
    }
    const { analyser } = sinks.get(receiver), bins = new Float32Array(analyser.frequencyBinCount);
    analyser.getFloatFrequencyData(bins);
    const levels = frequencies.map(hz => {
      const bin = Math.round(hz * analyser.fftSize / ctx.sampleRate);
      return Math.round(Math.max(-150, ...bins.slice(bin - 1, bin + 2)));
    });
    const stats = await receiver.getStats();
    const rtp = [...stats.values()].find(s => s.type === 'inbound-rtp' && s.kind === 'audio');
    return { levels, bytes: rtp?.bytesReceived || 0, codec: stats.get(rtp?.codecId)?.mimeType };
  };
  const playerState = lane => {
    const track = session()?.getTransceivers()[lane === 'voice' ? 0 : 3]?.receiver.track;
    const player = audioPlayers.find(element => track && element.srcObject?.getAudioTracks().includes(track));
    return player && { paused: player.paused, muted: player.muted, volume: player.volume, time: player.currentTime };
  };
  globalThis.qaSound = { call, endCall, toggleMute, runtime, session, levels, playerState, updateMediaPreferences };
  return true;
})"""

def click(window, selector):
    match = "document.querySelector(" + json.dumps(selector) + ")"
    window.wait("!!" + match)
    window.js(match + ".click()")


def share_menu(window, label):
    click(window, '.call-dock [aria-label="Ekran Paylaş"]')
    expression = "[...document.querySelectorAll('.sg-pop button')].find(b => b.textContent.trim() === " + json.dumps(label) + ")"
    window.wait("!!" + expression)
    window.js(expression + ".click()")


def pick_share(window, with_sound):
    click(window, '.call-dock [aria-label="Ekran Paylaş"]')
    window.wait("!!document.querySelector('.share-source')")
    assert window.js("document.querySelector('.share-picker input[role=switch]').checked") == with_sound
    click(window, ".share-source")
    window.wait("!!qaSound.call.shared")
    window.wait("qaSound.call.shared.getAudioTracks().length === " + ("1" if with_sound else "0"))
    window.wait("document.querySelector('.call-dock [data-share-sound]')?.getAttribute('aria-pressed') === " +
                json.dumps(str(with_sound).lower()))


def screen_menu(window):
    selector = '.call-tile[data-feed$=":screen"]'
    window.js("document.querySelector(" + json.dumps(selector) + ").dispatchEvent(new MouseEvent('contextmenu', " +
              "{bubbles:true, cancelable:true, clientX:100, clientY:100}))")
    window.wait("!!document.querySelector('.call-mixer input')")


def join_voice_channel(sender, viewer, viewer_id):
    name = "Audio QA " + secrets.token_hex(4)
    rail = '[aria-label="' + name + '"]'
    click(sender, '[aria-label="Bir Sunucu Ekle"]')
    click(sender, '[data-space=custom]')
    click(sender, '[data-space=friends-audience]')
    sender.wait("!!document.querySelector('.space-setup form')")
    sender.js("""(name => {
      const form = document.querySelector('.space-setup form'), input = form.elements.namedItem('name');
      input.value = name; input.dispatchEvent(new Event('input',{bubbles:true})); form.requestSubmit();
    })(""" + json.dumps(name) + ")")
    sender.wait("!!document.querySelector(" + json.dumps(rail) + ")")
    def voice_row(window):
        return next((r for r in qa.invoke(window, 'rooms') if r['type'] == 'voice' and r['title'] == name), None)
    owner_row = qa.eventually(lambda: voice_row(sender), "owner's signed voice channel")
    click(sender, '.sh-server-head [data-social=invite]')
    actor = qa.contact(sender, viewer_id)['actor']
    click(sender, '.tc-invite-picker button[data-invite-member=' + json.dumps(actor) + ']')
    guest_row = qa.eventually(lambda: voice_row(viewer), "viewer receives the voice channel grant")
    viewer.js("import('./embedded-peers.js').then(m=>m.setRoomChoice(" + json.dumps(guest_row['id']) + ", true))")
    click(sender, '.tc-invite-link [aria-label=Kapat]')
    for window, row in ((sender, owner_row), (viewer, guest_row)):
        click(window, rail)
        click(window, '.sh-channel[data-key=' + json.dumps(row['channel']) + ']')
        window.wait("!!qaSound.call.info?.serverId && qaSound.call.active && !!document.querySelector('.call-stage')")


def sample(window, lane, expected_hz, label):
    frequency_order = (523, 997, 733, 1663)
    latest = None
    stable = 0
    deadline = time.monotonic() + 10
    while time.monotonic() < deadline:
        latest = window.js("qaSound.levels(" + json.dumps(lane) + ")")
        if latest:
            matches = all((db > -40 if hz in expected_hz else db < -55)
                          for hz, db in zip(frequency_order, latest["levels"]))
            if expected_hz:
                matches = matches and latest["bytes"] > 0 and latest.get("codec", "").lower() == "audio/opus"
            stable = stable + 1 if matches else 0
            if stable >= 3:
                return latest
        time.sleep(0.1)
    raise AssertionError(f"{label} {lane}: expected {expected_hz}, measured {latest}")


def verify(exe):
    with tempfile.TemporaryDirectory(prefix="turkcord-share-peers-") as folder, ExitStack() as stack:
        windows = [stack.enter_context(qa.opened(exe, Path(folder)/name, name, secrets.token_urlsafe(27)))
                   for name in ("share.sender", "share.viewer")]
        sender, viewer = windows
        sender_id = qa.invoke(sender, "status")["id"]
        viewer_status = qa.invoke(viewer, "status")
        qa.invoke(sender, "request", viewer_status["addressCode"])
        qa.eventually(lambda: (qa.contact(viewer, sender_id) or {}).get("state") == "incoming", "addressed request")
        qa.invoke(viewer, "accept", sender_id)
        qa.eventually(lambda: (qa.contact(sender, viewer_status["id"]) or {}).get("state") == "friend", "friend accepted")
        scope = qa.contact(sender, viewer_status["id"])["scope"]
        for w, voice in zip(windows, (733, 1663)):
            w.js("document.querySelector('.space-setup [aria-label=Kapat]')?.click()")
            w.js(SETUP + "(" + str(voice) + ")")
            event = {"id": scope[3:], "name": "Share audio QA", "incoming": True}
            w.js("window.dispatchEvent(new CustomEvent('incoming-call-accept',{detail:" + json.dumps(event) + "}))")
            w.wait("!!document.querySelector('.call-stage')")
        viewer.js("qaSound.updateMediaPreferences({streamAudio:false})")
        pick_share(viewer, False)
        watch = '.call-tile[data-feed$=":screen"] .stream-watch'
        sound_toggle = '.call-dock [data-share-sound]'
        click(sender, watch)
        results = {"directSavedOff": sample(sender, "system", set(), "saved-off direct share")}
        click(viewer, sound_toggle)
        results["directSoundEnabled"] = sample(sender, "system", {523}, "sound enabled during direct call")
        results["directVoice"] = sample(sender, "voice", {1663}, "direct call voice")
        for w in windows:
            w.js("qaSound.endCall(true)")
            w.wait("!qaSound.call.active && !qaSound.session()")

        join_voice_channel(sender, viewer, viewer_status["id"])
        results.update({"senderVoiceAtViewer": sample(viewer, "voice", {733}, "initial"),
                        "viewerVoiceAtSender": sample(sender, "voice", {1663}, "initial")})
        pick_share(sender, True)
        sender.js("qaSound.shareId = qaSound.call.shared.id; true")
        sender.js("qaSound.toggleMute()")
        results["beforeWatch"] = sample(viewer, "system", set(), "before watching")
        click(viewer, watch)
        results["shareWithMutedMic"] = sample(viewer, "system", {523}, "watching window")
        viewer.wait("qaSound.playerState('system')?.paused === false && !qaSound.playerState('system').muted")
        playback_time = viewer.js("qaSound.playerState('system').time")
        viewer.wait("qaSound.playerState('system').time > " + str(playback_time + 0.1))
        results["mutedMic"] = sample(viewer, "voice", set(), "microphone muted")
        sender.js("qaSound.toggleMute()")
        results["unmutedMic"] = sample(viewer, "voice", {733}, "microphone unmuted")
        screen_menu(viewer)
        viewer.js("const volume = document.querySelector('.call-mixer input'); volume.value = 25; " +
                  "volume.dispatchEvent(new Event('input',{bubbles:true})); true")
        viewer.wait("qaSound.playerState('system')?.volume === 0.25 && qaSound.playerState('voice')?.volume === 1")
        results["viewerPlaybackVolume"] = viewer.js("qaSound.playerState('system')")
        results["voiceAtReducedShareVolume"] = sample(viewer, "voice", {733}, "viewer lowered share volume")
        viewer.js("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))")
        click(sender, sound_toggle)
        sender.wait("qaSound.call.shared.getAudioTracks().length === 0")
        results["senderDisablesShareSound"] = sample(viewer, "system", set(), "sender switched sound off")
        results["liveOffKeepsVoice"] = sample(viewer, "voice", {733}, "sender switched sound off")
        sender.js("desktop.shareAudio.setFrequencies([523, 997])")
        click(sender, sound_toggle)
        sender.wait("qaSound.call.shared.getAudioTracks().length === 1")
        results["twoSourceShare"] = sample(viewer, "system", {523, 997}, "two-source input")
        share_menu(sender, "Kaynağı değiştir")
        click(sender, '.share-picker .sg-dialog-head [aria-label="Kapat"]')
        assert sender.js("qaSound.shareId === qaSound.call.shared.id")
        results["cancelKeepsShare"] = sample(viewer, "system", {523, 997}, "cancel replacement")
        results["cancelKeepsVoice"] = sample(viewer, "voice", {733}, "cancel replacement")
        screen_menu(viewer)
        viewer.js("[...document.querySelector('.call-mixer').parentElement.querySelectorAll('button')]" +
                  ".find(b=>b.textContent.trim()==='Yayını izlemeyi bırak').click()")
        results["unwatchSilencesShare"] = sample(viewer, "system", set(), "unwatch")
        viewer.wait("qaSound.playerState('system')?.paused && qaSound.playerState('system').muted")
        results["unwatchKeepsVoice"] = sample(viewer, "voice", {733}, "unwatch")
        click(viewer, watch)
        results["rewatch"] = sample(viewer, "system", {523, 997}, "rewatch")
        viewer.wait("qaSound.playerState('system')?.paused === false && qaSound.playerState('system').volume === 0.25")
        share_menu(sender, "Yayını durdur")
        sender.wait("!qaSound.call.shared")
        viewer.wait("!qaSound.runtime.otherCallers().some(p => p.screen)")
        results["stopSilencesShare"] = sample(viewer, "system", set(), "stop")
        results["stopKeepsVoice"] = sample(viewer, "voice", {733}, "stop")
        assert results["stopKeepsVoice"]["bytes"] > results["senderVoiceAtViewer"]["bytes"]
        return {"result": "pass", "levelOrderHz": [523, 997, 733, 1663], "observations": results}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--exe", type=Path, default=qa.qa.DEFAULT_EXE)
    args = parser.parse_args()
    os.environ["TURKCORD_RELAY_MODE"] = "disabled"
    with synthetic_package(args.exe.resolve()) as fixture_exe:
        print(json.dumps(verify(fixture_exe), indent=2))
