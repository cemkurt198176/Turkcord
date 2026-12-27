"""Verify Windows process loopback with three QA windows and synthetic child renderers.

The optional --include-display reads the current render mix for 1.25 seconds.
Only levels of the three known tones leave a measurement process. No audio files,
microphones, screen pixels, network connections, or volume changes are involved.
"""
import argparse
from contextlib import contextmanager, ExitStack
import ctypes
from ctypes import wintypes
import io
import json
import math
import os
from pathlib import Path
import subprocess
import sys
import threading
import wave

import numpy as np


RATE = 48000
TONES = {"game": 523, "unrelated": 997, "call": 1663}
LEVEL = 0.035
SCRIPT = str(Path(__file__).resolve())


def play(role):
    import winsound
    phase = (2 * math.pi * TONES[role] / RATE) * np.arange(RATE)
    samples = (np.sin(phase) * (32767 * LEVEL)).astype("<i2").tobytes()
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wav:
        wav.setparams((1, 2, RATE, 0, "NONE", "not compressed"))
        wav.writeframes(samples * 24)
    while True:
        winsound.PlaySound(buf.getvalue(), winsound.SND_MEMORY | winsound.SND_NODEFAULT)


def tone_levels(pcm):
    samples = np.frombuffer(pcm, dtype="<i2").reshape(-1, 2) / 32768
    samples = samples[-RATE:]  # Ignore the first quarter second of stream startup.
    taper = np.hanning(RATE)
    spectrum = 2 * abs(np.fft.rfft(samples * taper[:, None], axis=0)) / taper.sum()
    # Integer Hz map to FFT bins in this one-second record. Allow small clock drift.
    return {role: round(20 * math.log10(max(spectrum[f-1:f+2].max(), 1e-8)), 2)
            for role, f in TONES.items()}


def capture(helper, target):
    route = ["display"] if target == "display" else ["window", str(target)]
    with subprocess.Popen([str(helper), *route, str(os.getpid())], stdin=subprocess.DEVNULL,
                          stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                          creationflags=subprocess.CREATE_NO_WINDOW) as proc:
        deadline = threading.Timer(6, proc.kill)
        deadline.start()
        try:
            status = proc.stderr.readline().strip()
            if status != b"READY":
                raise RuntimeError(f"Native startup failed: {status.decode(errors='replace')!r}")
            required = 4 * (RATE + RATE // 4)
            pcm = proc.stdout.read(required)
            if len(pcm) != required:
                raise RuntimeError(f"Expected {required} PCM bytes, got {len(pcm)}")
            return tone_levels(pcm)
        finally:
            proc.kill()
            deadline.cancel()
            proc.wait()


def serve(role, helper):
    user = ctypes.WinDLL("user32", use_last_error=True)
    user.CreateWindowExW.restype = wintypes.HWND
    # This process owns a real top-level HWND. Its renderer child produces the
    # audio, like a game launcher or Electron's audio utility process.
    hwnd = user.CreateWindowExW(0x08000080, "STATIC", f"Turkcord QA {role}",
                                0x90000000, -30000, -30000, 50, 50, None, None, None, None)
    if not hwnd:
        raise ctypes.WinError(ctypes.get_last_error())
    with subprocess.Popen([sys.executable, "-B", SCRIPT, "--tone", role],
                          stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                          creationflags=subprocess.CREATE_NO_WINDOW) as renderer:
        try:
            print(json.dumps({"hwnd": hwnd}), flush=True)
            for line in sys.stdin:
                target = json.loads(line)
                try:
                    if renderer.poll() is not None:
                        raise RuntimeError(f"{role} renderer exited")
                    print(json.dumps(capture(helper, target)), flush=True)
                except Exception as exc:
                    print(json.dumps({"error": str(exc)}), flush=True)
        finally:
            renderer.terminate()
            renderer.wait()
            user.DestroyWindow(wintypes.HWND(hwnd))


@contextmanager
def actor(role, helper):
    with subprocess.Popen([sys.executable, "-B", SCRIPT, "--actor", role, "--helper", str(helper)],
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True,
                          creationflags=subprocess.CREATE_NO_WINDOW) as proc:
        try:
            hwnd = json.loads(proc.stdout.readline())["hwnd"]
            yield proc, hwnd
        finally:
            proc.stdin.close()
            proc.wait(timeout=10)


def measure(reader, target):
    reader.stdin.write(json.dumps(target) + "\n")
    reader.stdin.flush()
    levels = json.loads(reader.stdout.readline())
    if "error" in levels:
        raise RuntimeError(levels["error"])
    return levels


def verify(helper, include_display):
    if not helper.is_file():
        raise FileNotFoundError(helper)
    with ExitStack() as stack:
        actors = {role: stack.enter_context(actor(role, helper)) for role in TONES}
        controls = {}
        for role, (_, hwnd) in actors.items():
            reader = actors["game" if role == "call" else "call"][0]
            controls[role] = measure(reader, hwnd)
        display = measure(actors["call"][0], "display") if include_display else None
    for role, levels in controls.items():
        assert levels[role] > -58, f"{role} positive control is too quiet: {controls}"
        for other in TONES.keys() - {role}:
            assert levels[other] <= controls[other][other] - 25, f"{other} leaked to {role}: {controls}"
    if display is not None:
        for role in ("game", "unrelated"):
            assert abs(display[role] - controls[role][role]) < 9, f"{role} missing from display: {display}"
        assert display["call"] <= controls["call"]["call"] - 25, f"Own call leaked to display: {display}"
    return {"result": "pass", "frequenciesHz": TONES, "windowLevelsDbFS": controls,
            "displayLevelsDbFS": display}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--helper", type=Path, default=Path(SCRIPT).parents[1] / "native/share-audio/ShareAudio.exe")
    parser.add_argument("--include-display", action="store_true", help="measure 1.25 seconds of current output")
    parser.add_argument("--actor", choices=TONES, help=argparse.SUPPRESS)
    parser.add_argument("--tone", choices=TONES, help=argparse.SUPPRESS)
    args = parser.parse_args()
    if args.tone:
        play(args.tone)
    elif args.actor:
        serve(args.actor, args.helper)
    else:
        print(json.dumps(verify(args.helper.resolve(), args.include_display), indent=2))
