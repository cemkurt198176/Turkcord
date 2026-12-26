"""Launch the distributed ZIP after extracting it into a new Windows folder."""
import tempfile
from pathlib import Path, PurePosixPath
from tempfile import TemporaryDirectory
from zipfile import ZipFile
import hashlib
import importlib.util
import json
import os
import secrets
import sys
sys.dont_write_bytecode=True

HERE=Path(__file__).resolve().parent
ROOT=HERE.parent
spec=importlib.util.spec_from_file_location('portable_local_qa',HERE/'Test-LocalLogin.py')
qa=importlib.util.module_from_spec(spec)
spec.loader.exec_module(qa)
archive=ROOT/'release/Turkcord-Portable-Windows-x64.zip'
os.environ['TURKCORD_RELAY_MODE']='disabled'
manifest=json.loads((ROOT/'release/manifest.json').read_text(encoding='utf-8'))
with archive.open('rb') as binary:
    digest=hashlib.file_digest(binary,'sha256').hexdigest()
assert digest==manifest['artifacts'][archive.name]['sha256']
with TemporaryDirectory(prefix='turkcord-release-') as scratch:
    scratch=Path(scratch).resolve()
    with ZipFile(archive) as z:
        count=len(z.namelist())
        for name in z.namelist():
            parts=PurePosixPath(name).parts
            assert len(parts)>=2 and parts[0]=='Turkcord-Portable' and '..' not in parts and parts[1]!='data'
            assert (scratch / name).resolve().is_relative_to(scratch)
        z.extractall(scratch)
    exe=scratch/'Turkcord-Portable/Turkcord.exe'
    with qa.launch(exe,scratch/'QA profile',['--background-test-window']) as w:
        w.form('qa.portable',secrets.token_urlsafe(27),'QA')
        w.workspace('qa.portable')
        w.wait("!!document.querySelector('[data-space=defer]')")
        w.js("document.querySelector('[data-space=defer]').click()")
        assert w.js("document.querySelectorAll('.sh-dm').length===0 && !!document.querySelector('[aria-label=\"Bir Sunucu Ekle\"]')")
        w.wait("window.desktop.peer.run('status').then(s=>s.transport==='ready' && /^[a-f0-9]{64}$/.test(s.id) && s.contacts.length===0)")
result={'version':manifest['version'],'archive':archive.name,'sha256':digest,'fileCount':count,'passed':['ZIP matches the manifest and contains no portable data directory','Relocated executable opens in an isolated profile','New local signup reaches skippable onboarding and a clean home screen','Bundled Iroh worker starts from the extracted ZIP with a fresh identity and public relays disabled']}
(Path(tempfile.gettempdir())/'turkcord-archive.json').write_text(json.dumps(result,indent=2)+'\n',encoding='utf-8')
print(json.dumps(result))
