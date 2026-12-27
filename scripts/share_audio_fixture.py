"""Disposable Electron preload fixture for packaged screen-sharing QA."""
from contextlib import contextmanager
from pathlib import Path
import shutil
import tempfile


PRELOAD_FIXTURE = """
function exposeWithSyntheticAudio(name, bridge) {
  const grants = new Set(), sources = new Map();
  let frequencies = [523];
  contextBridge.exposeInMainWorld(name, {
    ...bridge,
    async listSources(kind) {
      const offered = await bridge.listSources(kind);
      if (kind !== 'window') return [];
      if (offered.length !== 1 || offered[0].name !== 'Turkcord') throw Error('Expected self-only QA catalog');
      return offered.map(item => ({ ...item, systemAudio: true }));
    },
    async selectSource(id) {
      const token = await bridge.selectSource(id, false);
      grants.add(token);
      return token;
    },
    shareAudio: {
      setFrequencies(hz) { frequencies = hz; },
      async start(token) {
        if (!grants.has(token) || sources.has(token)) return false;
        sources.set(token, { frame: 0 });
        return true;
      },
      async read(token) {
        const source = sources.get(token);
        await new Promise(resolve => setTimeout(resolve, 20));
        if (!source || sources.get(token) !== source) return null;
        const pcm = new Int16Array(960 * 2);
        for (let i = 0; i < 960; ++i, ++source.frame) {
          const sum = frequencies.reduce((v, hz) => v + Math.sin(2 * Math.PI * hz * source.frame / 48000), 0);
          pcm[2*i] = pcm[2*i+1] = Math.round(4600 * sum);
        }
        return new Uint8Array(pcm.buffer);
      },
      async stop(token) { sources.delete(token); }
    }
  });
}
"""


@contextmanager
def synthetic_package(exe):
    """Copy runtime and app payload only. Replace the three capture IPC calls in the copy."""
    with tempfile.TemporaryDirectory(prefix="turkcord-generated-pcm-") as folder:
        target = Path(folder)
        shutil.copytree(exe.parent / "resources/app", target / "resources/app")
        shutil.copytree(exe.parent / "locales", target / "locales")
        for path in exe.parent.iterdir():
            if path.is_file() and (path == exe or path.suffix in {".dll", ".pak", ".dat", ".bin", ".json"}):
                shutil.copyfile(path, target / path.name)
        preload = target / "resources/app/preload.cjs"
        script = preload.read_text(encoding="utf-8")
        expose = "contextBridge.exposeInMainWorld("
        assert script.count(expose) == 1, "Unsupported preload export"
        preload.write_text(script.replace(expose, "exposeWithSyntheticAudio(") + PRELOAD_FIXTURE, encoding="utf-8")
        yield target / exe.name
