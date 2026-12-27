"""Verify the portable login gate using disposable profiles copied from an older build."""
import argparse
from contextlib import closing
import importlib.util
import json
import os
from pathlib import Path
import secrets
import shutil
import sqlite3
import tempfile
import uuid

spec = importlib.util.spec_from_file_location("login_qa", Path(__file__).with_name("Test-LocalLogin.py"))
qa = importlib.util.module_from_spec(spec)
spec.loader.exec_module(qa)
os.environ["TURKCORD_RELAY_MODE"] = "disabled"
BACKGROUND = ["--background-test-window"]


def check(previous, candidate):
    username, password = "qa.copied", secrets.token_urlsafe(24)
    with tempfile.TemporaryDirectory(prefix="turkcord-copied-login-") as temp:
        base = Path(temp)
        source = base / "original"
        with qa.launch(previous, source, BACKGROUND) as w:
            w.form(username, password, "QA Copy")
            original = w.workspace(username)
            w.js("desktop.peer.run('setProfile', {username:'qa.copied',name:'QA Copy'})")
            w.js("desktop.history.run('write','dm/qa-copy','create',null,{text:'saved chat'})")
            w.js("localStorage.setItem('qa-setting','saved preference')")
            assert w.js("desktop.setRemember(true)")

        def verify_workspace(w, same_device=True):
            active = w.workspace(username)
            for key in ('id', 'peerId', 'name', 'username'):
                assert active[key] == original[key], key
            if same_device:
                assert active['deviceId'] == original['deviceId']
            assert w.js("desktop.history.run('project','dm/qa-copy').map(m=>m.text)") == ["saved chat"]
            assert w.js("localStorage.getItem('qa-setting')") == 'saved preference'

        for scenario in ("complete-remember", "complete-password", "placeholder-remember", "missing-password",
                         "placeholder-invalid-session"):
            folder = base / scenario
            shutil.copytree(source, folder)
            registry = folder / "accounts.json"
            if scenario.startswith("placeholder"):
                registry.write_text(json.dumps(dict(version=2, deviceId=str(uuid.uuid4()), accounts=[
                    dict(id="default", peerId=str(uuid.uuid4()), name="", username="", legacy=True)
                ])), encoding="utf-8")
            if scenario.startswith("missing"):
                registry.unlink()
            remembered = scenario.endswith("remember")
            if scenario == "placeholder-invalid-session":
                (folder / "remembered-session.json").write_text('"invalid"', encoding="utf-8")
            elif not remembered:
                (folder / "remembered-session.json").unlink()
            with qa.launch(candidate, folder, BACKGROUND, remembered=remembered) as w:
                if not remembered:
                    assert w.js("document.querySelector('#gate-title').textContent") == 'Oturum aç'
                    assert w.js("[...document.querySelectorAll('[data-mode]:not([hidden])')].map(x=>x.dataset.mode)") == ['create']
                    w.form(username, 'incorrect-password')
                    w.wait("document.querySelector('#error')?.textContent.includes('hatalı')")
                    assert w.js("desktop.accountStart().then(()=>false,()=>true)")
                    w.form(username.upper(), password)
                verify_workspace(w, scenario != "missing-password" and scenario != "placeholder-invalid-session")
                if remembered and scenario.startswith("placeholder"):
                    w.switch()
                    w.form(username, password)
                    verify_workspace(w)
            assert len([a for a in json.loads(registry.read_text())["accounts"] if a.get("verifier")]) == 1
            print("PASS", scenario, flush=True)

        folder = base / "changed-profile"
        shutil.copytree(source, folder)
        (folder / "accounts.json").unlink()
        with closing(sqlite3.connect(folder / "peers" / original["id"] / "options.sqlite")) as db:
            doc = json.loads(db.execute("SELECT v FROM options WHERE k='selfProfile'").fetchone()[0])
            doc["data"]["username"] = "qa.changed"
            db.execute("UPDATE options SET v=? WHERE k='selfProfile'", (json.dumps(doc),))
            db.commit()
        with qa.launch(candidate, folder, BACKGROUND) as w:
            w.form("qa.changed", password)
            w.wait("document.querySelector('#error')?.textContent.includes('hatalı')")
            assert w.js("desktop.accountStart().then(()=>false,()=>true)")
        print("PASS modified signed profile stays locked", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("previous", type=Path)
    parser.add_argument("candidate", type=Path)
    args = parser.parse_args()
    check(args.previous.resolve(strict=True), args.candidate.resolve(strict=True))
