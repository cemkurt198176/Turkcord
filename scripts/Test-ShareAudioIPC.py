"""Measure a synthetic window's 523 Hz tone through packaged native capture, IPC and the audio worklet.

The private desktop is never displayed. Windows can end the synthetic window's
video track there, so the report includes its initial and final states. This
fixture exercises the audio path for the selected source grant.
"""
import argparse
from contextlib import contextmanager
import ctypes
from ctypes import wintypes
import importlib.util
import json
from pathlib import Path
import secrets
import socket
import subprocess
import sys
import tempfile
import threading
import time
import traceback
from urllib.request import urlopen

import websocket

HERE = Path(__file__).resolve().parent


def load(name, file):
    spec = importlib.util.spec_from_file_location(name, HERE / file)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def require_private_desktop():
    user = ctypes.WinDLL("user32", use_last_error=True)
    user.GetThreadDesktop.restype = wintypes.HANDLE
    desktop = user.GetThreadDesktop(ctypes.windll.kernel32.GetCurrentThreadId())
    name = ctypes.create_unicode_buffer(256)
    needed = wintypes.DWORD()
    if not user.GetUserObjectInformationW(wintypes.HANDLE(desktop), 2, name, ctypes.sizeof(name),
                                          ctypes.byref(needed)) or not name.value.startswith("Turkcord-QA-"):
        raise RuntimeError("This capture test requires a private QA desktop")


def actor(title):
    import tkinter
    require_private_desktop()
    window = tkinter.Tk()
    window.title(title)
    window.geometry("360x200+40+40")
    canvas = tkinter.Canvas(window, background="navy")
    canvas.pack(fill="both", expand=True)
    dot = canvas.create_oval(10, 55, 30, 75, fill="yellow")

    def frame(n=0):
        x = n % 300
        canvas.coords(dot, x, 55, x + 20, 75)
        window.after(50, frame, n + 4)

    frame()
    window.update()
    print("READY", flush=True)
    # Play a known tone only once the source has been selected.
    def sound():
        if sys.stdin.readline().strip() == "play":
            load("tones", "Test-ShareAudioIsolation.py").play("game")
    threading.Thread(target=sound, daemon=True).start()
    window.mainloop()


@contextmanager
def application(exe, profile):
    qa = load("login", "Test-LocalLogin.py")
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    args = [str(exe), f"--test-profile={profile}", f"--remote-debugging-port={port}",
            "--remote-debugging-address=127.0.0.1", "--autoplay-policy=no-user-gesture-required"]
    app = subprocess.Popen(args, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    client = None
    try:
        deadline = time.monotonic() + 20
        while time.monotonic() < deadline and app.poll() is None:
            try:
                pages = json.load(urlopen(f"http://127.0.0.1:{port}/json/list", timeout=1))
                page = next(p for p in pages if p["url"] == "app://login.turkcord/login.html")
                break
            except (OSError, StopIteration):
                time.sleep(.1)
        else:
            raise RuntimeError("Private desktop login window did not appear")
        client = websocket.create_connection(page["webSocketDebuggerUrl"], timeout=22, suppress_origin=True)
        window = qa.Window(client)
        window.gate()
        window.form("qa.audioipc", secrets.token_urlsafe(24), "QA Audio IPC")
        window.wait("location.pathname === '/index.html' && !!window.desktop?.shareAudio")
        yield window
    finally:
        if client:
            try:
                client.send(json.dumps(dict(id=90001, method="Runtime.evaluate",
                    params=dict(expression="setTimeout(()=>desktop.windowAction('quit'),0)"))))
            finally:
                client.close()
        try:
            app.wait(timeout=6)
        except subprocess.TimeoutExpired:
            app.terminate()
            app.wait(timeout=5)


MEASURE = """(async () => {
    const { connectShareSound } = await import('./share-sound.js');
    const stream = await navigator.mediaDevices.getDisplayMedia({video:true, audio:false});
    const video = stream.getVideoTracks()[0];
    const initialVideoState = video.readyState;
    const context = new AudioContext({ sampleRate:48000, sinkId:{type:'none'} });
    let close, interrupted = false;
    try {
        await context.resume();
        const gain = context.createGain(), analyser = context.createAnalyser();
        analyser.fftSize = 8192; analyser.smoothingTimeConstant = 0;
        gain.connect(analyser).connect(context.destination);
        close = await connectShareSound(context, gain, qaGrant, () => { interrupted = true; });
        const values = new Float32Array(analyser.frequencyBinCount), samples = [];
        const level = hz => {
            const bin = Math.round(hz * analyser.fftSize / context.sampleRate);
            return Math.max(...values.slice(bin-1,bin+2), -160);
        };
        for (let i=0; i<10; ++i) {
            await new Promise(resolve => setTimeout(resolve,150));
            analyser.getFloatFrequencyData(values);
            samples.push([level(523), level(997), level(1663)]);
        }
        return { samples, interrupted, initialVideoState, finalVideoState:video.readyState };
    } finally {
        close?.();
        stream.getTracks().forEach(t => t.stop());
        await desktop.sourceBoard('release', qaGrant);
        await context.close();
    }
})()"""


def verify(exe, profile):
    require_private_desktop()
    title = "Turkcord QA IPC " + secrets.token_hex(8)
    with application(exe, profile) as window:
        target = subprocess.Popen([sys.executable, "-B", __file__, "--actor", title],
                                  stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
        try:
            assert target.stdout.readline().strip() == "READY", "Synthetic window failed to launch"
            assert window.js("desktop.shareAudio.start('invalid')") is False
            select = """(async title => {
                const offers = await desktop.listSources('window');
                const offer = offers.find(s => s.name === title);
                if (!offer) throw Error('Synthetic window missing from private desktop picker');
                if (!offer.systemAudio) throw Error('Synthetic window did not offer audio');
                globalThis.qaGrant = await desktop.selectSource(offer.id, true);
                return typeof qaGrant === 'string';
            })"""
            selection = select + "(" + json.dumps(title) + ").catch(e => String(e))"
            result = window.js(selection)
            if result is not True:
                raise RuntimeError(result)
            target.stdin.write("play\n")
            target.stdin.flush()
            reply = window.command("Runtime.evaluate", expression=MEASURE + ".catch(e=>({error:String(e)}))",
                                   awaitPromise=True, returnByValue=True, userGesture=True)
            data = reply["result"].get("value", {})
            if "samples" not in data:
                raise RuntimeError(data.get("error") or str(reply))
            last = data["samples"][-7:]
            detected = sum(s[0] > -60 and s[0] - max(s[1:]) > 25 for s in last)
            assert detected >= 5 and not data["interrupted"] and data["initialVideoState"] == "live", data
            return {"result": "pass", "detections": detected, "windows": len(last), "toneHz": 523,
                    "levelsDbFS": dict(zip([523, 997, 1663], last[-1])),
                    "videoAtSelection": data["initialVideoState"], "videoAtEnd": data["finalVideoState"]}
        finally:
            target.terminate()
            target.wait(timeout=5)


if __name__ == "__main__":
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("--exe", type=Path)
    args.add_argument("--actor")
    args.add_argument("--internal", type=Path)
    opts = args.parse_args()
    if opts.actor:
        actor(opts.actor)
    elif opts.internal:
        try:
            result = verify(opts.exe, opts.internal / "profile")
        except Exception:
            result = {"result": "fail", "error": traceback.format_exc()}
        (opts.internal / "result.json").write_text(json.dumps(result), encoding="utf-8")
    else:
        if not opts.exe or not opts.exe.is_file():
            args.error("--exe must identify the packaged Turkcord executable")
        with tempfile.TemporaryDirectory(prefix="turkcord-qa-audioipc-") as temp:
            desktop = load("floating", "Test-DynamicFloating.py")
            code = desktop.on_isolated_desktop(
                [sys.executable, "-B", __file__, "--exe", str(opts.exe.resolve()), "--internal", temp], timeout=100)
            if code:
                raise SystemExit(code)
            result = json.loads((Path(temp) / "result.json").read_text(encoding="utf-8"))
            print(json.dumps(result, indent=2))
            raise SystemExit(result["result"] != "pass")
