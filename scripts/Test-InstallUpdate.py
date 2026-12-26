"""Exercise the real Windows installer on disposable portable folders without using a user profile."""
from pathlib import Path
from tempfile import TemporaryDirectory, gettempdir
from zipfile import ZipFile, ZipInfo
from uuid import uuid4
import hashlib
import json
import os
import shutil
import subprocess
import time

HERE = Path(__file__).resolve().parent
COMPILER = Path(os.environ["WINDIR"]) / "Microsoft.NET/Framework64/v4.0.30319/csc.exe"

# A tiny process simulates the handoff. Startup never reads real account or network state.
PROGRAM = r"""
using System;
using System.IO;
using System.Threading;
using System.Reflection;
[assembly: AssemblyProduct("Turkcord")]
[assembly: AssemblyInformationalVersion("VERSION")]
class Portable {
    static int Main(string[] args) {
        string root = AppDomain.CurrentDomain.BaseDirectory;
        if (args[0] == "wait") {
            for (int i = 0; i < 300; i++) {
                if (File.Exists(Path.Combine(args[1], "ready"))) {
                    if (args[2] == "host") {
                        // The real app waits for the host to release its executable.
                        for (int j = 0; j < 200; j++) {
                            if (File.Exists(Path.Combine(root, "handoff"))) return 0;
                            Thread.Sleep(100);
                        }
                        return 2;
                    }
                    if (args[2] != "cancel") return 0;
                    File.WriteAllText(Path.Combine(args[1], "cancel"), "cancel");
                    Thread.Sleep(15000);
                    return 2;
                }
                Thread.Sleep(100);
            }
            return 2;
        }
        if (File.Exists(Path.Combine(root, "data.backup.lock"))) return 3;
        if (args[0] == "--updated") {
            if (File.Exists(Path.Combine(root, "crash"))) return 4;
            string job = "Turkcord-Update-" + Guid.Parse(args[1].Substring("--update-job=".Length));
            File.WriteAllText(Path.Combine(Path.GetTempPath(), job, "started"), "ok");
        }
        File.WriteAllText(Path.Combine(root, "launched"), "VERSION " + args[0]);
        return 0;
    }
}
"""


def compile_app(base, version):
    source = base / "stub.cs"
    application = base / (version + ".exe")
    source.write_text(PROGRAM.replace("VERSION", version), encoding="utf-8")
    subprocess.run([COMPILER, "/nologo", "/target:winexe", "/out:" + str(application), source], check=True)
    return application.read_bytes()


def exercise(base, old, new, case):
    root = base / ("portable folder " + case)
    app = root / "resources/app"
    app.mkdir(parents=True)
    (root / "data").mkdir()
    (root / "data/history").write_bytes(b"personal files")
    (app / "extras").write_bytes(b"user extras")
    exe = root / "Turkcord.exe"
    exe.write_bytes(old)
    (app / "main.cjs").write_text("old")
    (app / "package.json").write_text(json.dumps({"name": "turkcord", "version": "1.0.1"}))
    if case == "crash":
        (root / "crash").touch()
    job = Path(gettempdir()) / ("Turkcord-Update-" + str(uuid4()))
    job.mkdir()
    helper = job / "Install-Update.ps1"
    archive = job / "update.zip"
    process = None
    try:
        shutil.copyfile(HERE / helper.name, helper)
        if case == "host":
            (app / "native").mkdir()
            shutil.copyfile(helper, app / helper.name)
            host = app / "native/UpdateHost.exe"
            subprocess.run([COMPILER, "/nologo", "/target:winexe", "/platform:x64",
                            "/out:" + str(host), HERE.parent / "native/UpdateHost.cs"], check=True)
        if case == "cancel-before":
            (job / "cancel").touch()
        with ZipFile(archive, "w") as bundle:
            prefix = "Turkcord-Portable/"
            bundle.writestr(prefix + "Turkcord.exe", new)
            bundle.writestr(prefix + "resources/app/main.cjs", b"new")
            bundle.writestr(prefix + "resources/app/package.json",
                            json.dumps({"name": "turkcord", "version": "1.0.2", "main": "main.cjs"}))
            bundle.write(helper, prefix + "resources/app/Install-Update.ps1")
            if case == "traversal":
                bundle.writestr(prefix + "resources/app/../../data/history", b"invalid")
            if case == "profile":
                bundle.writestr(prefix + "DATA/history", b"invalid")
            if case == "blocked":
                bundle.writestr(prefix + "resources/app/extras/conflict", b"invalid")
            if case == "symlink":
                entry = ZipInfo(prefix + "resources/app/link")
                entry.create_system = 3
                entry.external_attr = 0o120777 << 16
                bundle.writestr(entry, "../../data")
        digest = hashlib.sha256(archive.read_bytes()).hexdigest() if case != "digest" else "0" * 64
        process = subprocess.Popen([exe, "wait", job, case])
        if case == "host":
            # Use the same detached Windows process mode as Electron. The
            # installer must survive both the launcher and the old process.
            launcher = """
                const child = require('node:child_process').spawn(process.argv[1], process.argv.slice(2),
                    {detached:true, windowsHide:true, stdio:'ignore'});
                child.on('exit', code => process.exit(code === 0 ? 0 : 1));
            """
            result = subprocess.run(["node", "-e", launcher, host, job.name.removeprefix("Turkcord-Update-"),
                                     str(process.pid), digest, "1.0.2"], cwd=base, capture_output=True, timeout=90)
            assert result.returncode == 0 and (job / "ready").is_file(), result.stderr
            (root / "handoff").touch()
            process.wait(10)
            (root / "handoff").unlink()
            for _ in range(300):
                if not job.exists():
                    break
                time.sleep(0.1)
        else:
            result = subprocess.run(["powershell.exe", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
                                     "-File", helper, "-InstallDir", root, "-Archive", archive,
                                     "-ExpectedHash", digest, "-ExpectedVersion", "1.0.2",
                                     "-AppProcessId", str(process.pid)], cwd=job, capture_output=True, timeout=90)
        assert not (root / "data.backup.lock").exists(), (result.returncode, result.stdout, result.stderr)
        assert (root / "data/history").read_bytes() == b"personal files"
        assert (app / "extras").read_bytes() == b"user extras"
        success = case in ("success", "host")
        assert (result.returncode == 0) == success, (case, result.stderr[-500:])
        assert exe.read_bytes() == (new if success else old)
        assert (app / "main.cjs").read_text() == ("new" if success else "old")
        assert (app / helper.name).exists() == success
        if success or case in ("crash", "blocked"):
            process.wait(5)
            for _ in range(50):
                if (root / "launched").exists():
                    break
                time.sleep(0.1)
            expected = "1.0.2 --updated" if success else "1.0.1 --update-failed"
            assert (root / "launched").read_text() == expected
        else:
            assert process.poll() is None, "A validation failure must not close the old app"
        assert not job.exists(), list(job.iterdir())
        assert not list(root.glob(".tc-update-*"))
        print("PASS", case)
    finally:
        if process and process.poll() is None:
            process.terminate()
            process.wait(5)
        if job.exists():
            shutil.rmtree(job)


if __name__ == "__main__":
    with TemporaryDirectory(prefix="turkcord-install-") as directory:
        base = Path(directory)
        old, new = compile_app(base, "1.0.1"), compile_app(base, "1.0.2")
        for case in ("host", "cancel-before", "cancel", "success", "digest", "profile", "traversal", "symlink", "crash", "blocked"):
            exercise(base, old, new, case)
