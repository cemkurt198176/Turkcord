"""Verify decoded voice and system audio across two disposable local Turkcord calls.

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
  const { call, toggleMute } = await import('./calls.js');
  const { updateMediaPreferences } = await import('./media-engine.js');
  updateMediaPreferences({ profile: 'studio', streamDucking: false });
  const ctx = new AudioContext({ sampleRate: 48000, sinkId: { type: 'none' } });
  await ctx.resume();
  const native = RTCPeerConnection;
  const links = [];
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
  globalThis.qaSound = { ctx, call, toggleMute, runtime, session, levels };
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
        results = {"senderVoiceAtViewer": sample(viewer, "voice", {733}, "initial"),
                   "viewerVoiceAtSender": sample(sender, "voice", {1663}, "initial")}
        click(sender, '.call-dock [aria-label="Ekran Paylaş"]')
        click(sender, ".share-source")
        sender.wait("!!qaSound.call.shared")
        assert sender.js("qaSound.call.shared.getAudioTracks().length === 0")
        sender.js("qaSound.shareId = qaSound.call.shared.id; true")
        share_menu(sender, "Yayın sesini aç")
        sender.wait("qaSound.call.shared.getAudioTracks().length === 1")
        sender.js("qaSound.toggleMute()")
        results["beforeWatch"] = sample(viewer, "system", set(), "before watching")
        click(viewer, '.call-tile[data-feed$=":screen"] .stream-watch')
        results["shareWithMutedMic"] = sample(viewer, "system", {523}, "watching window")
        results["mutedMic"] = sample(viewer, "voice", set(), "microphone muted")
        sender.js("qaSound.toggleMute()")
        results["unmutedMic"] = sample(viewer, "voice", {733}, "microphone unmuted")
        share_menu(sender, "Yayın sesini kapat")
        sender.wait("qaSound.call.shared.getAudioTracks().length === 0")
        results["senderDisablesShareSound"] = sample(viewer, "system", set(), "sender switched sound off")
        results["liveOffKeepsVoice"] = sample(viewer, "voice", {733}, "sender switched sound off")
        sender.js("desktop.shareAudio.setFrequencies([523, 997])")
        share_menu(sender, "Yayın sesini aç")
        sender.wait("qaSound.call.shared.getAudioTracks().length === 1")
        results["twoSourceShare"] = sample(viewer, "system", {523, 997}, "two-source input")
        share_menu(sender, "Kaynağı değiştir")
        click(sender, '.share-picker .sg-dialog-head [aria-label="Kapat"]')
        assert sender.js("qaSound.shareId === qaSound.call.shared.id")
        results["cancelKeepsShare"] = sample(viewer, "system", {523, 997}, "cancel replacement")
        results["cancelKeepsVoice"] = sample(viewer, "voice", {733}, "cancel replacement")
        viewer.js("qaSound.runtime.setPeerScreenWatching(qaSound.runtime.otherCallers().find(p => p.screen).id, false)")
        results["unwatchSilencesShare"] = sample(viewer, "system", set(), "unwatch")
        results["unwatchKeepsVoice"] = sample(viewer, "voice", {733}, "unwatch")
        click(viewer, '.call-tile[data-feed$=":screen"] .stream-watch')
        results["rewatch"] = sample(viewer, "system", {523, 997}, "rewatch")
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
