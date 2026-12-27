"""Verify the installed portable executable through its local login forms. No screenshots."""
from contextlib import contextmanager
from pathlib import Path
from urllib.request import urlopen
import argparse
import json
import os
import secrets
import socket
import subprocess
import tempfile
import time
import websocket

ROOT = Path(__file__).resolve().parents[1]
def packaged_executable():
    if os.environ.get('TURKCORD_TEST_EXE'):
        return Path(os.environ['TURKCORD_TEST_EXE'])
    manifest = ROOT / 'release/manifest.json'
    name = 'Turkcord-Portable'
    if manifest.is_file():
        candidate = json.loads(manifest.read_text(encoding='utf-8-sig'))['portableFolder']
        if candidate.startswith('Turkcord-Portable') and Path(candidate).name == candidate:
            name = candidate
    return ROOT / 'release' / name / 'Turkcord.exe'


DEFAULT_EXE = packaged_executable()


class Window:
    def __init__(self, client, namespace='turkcord'):
        self.client = client
        self.namespace = namespace
        self.serial = 0
        self.on_event = None

    def command(self, method, **params):
        self.serial += 1
        self.client.send(json.dumps(dict(id=self.serial, method=method, params=params)))
        while True:
            result = json.loads(self.client.recv())
            if result.get('id') == self.serial:
                break
            if self.on_event and 'method' in result:
                self.on_event(result['method'], result.get('params', {}))
        if result.get('error'):
            raise RuntimeError(result['error'].get('message'))
        return result['result']

    def js(self, expression):
        value = self.command('Runtime.evaluate', expression=expression, awaitPromise=True, returnByValue=True)
        if value.get('exceptionDetails'):
            raise RuntimeError(value['exceptionDetails'].get('text', 'Renderer error'))
        return value['result'].get('value')

    def wait(self, expression):
        deadline = time.monotonic() + 16
        while time.monotonic() < deadline:
            try:
                if self.js(expression):
                    return
            except RuntimeError as err:
                if 'context' not in str(err).lower():
                    raise
            time.sleep(.08)
        raise AssertionError('Window did not reach expected state: ' + expression)

    def form(self, username, password, name=None):
        data = dict(username=username, password=password)
        if name:
            self.js("if (document.querySelector('#name-label').hidden) document.querySelector('[data-mode=create]').click()")
            data.update(name=name, confirmation=password)
        self.js('(() => {const form=document.querySelector("form");'
                'for(const [k,v] of Object.entries(' + json.dumps(data) + '))'
                'form.elements.namedItem(k).value=v; form.requestSubmit();})()')

    def gate(self):
        self.wait("location.hostname===" + json.dumps('login.' + self.namespace) +
                  " && document.querySelector('form')?.hidden===false")
        assert self.js("desktop.accountStart().then(()=>false,()=>true)")
        assert self.js("(()=>{try{desktop.history.run('scopes');return false;}catch{return true;}})()")

    def workspace(self, handle):
        self.wait("location.pathname==='/index.html' && !!document.querySelector('[aria-label=\"Profil ve durum\"]')")
        identity = self.js('desktop.accountStart()')
        assert identity['username'] == handle
        assert self.js('location.hostname') == identity['id'] + '.' + self.namespace
        assert set(identity) == {'id', 'peerId', 'deviceId', 'username', 'name'}
        return identity

    def switch(self):
        self.js("""document.querySelector('[aria-label="Profil ve durum"]').click()""")
        self.js("""[...document.querySelectorAll('.sg-pop button')].find(x=>x.textContent.trim()==='Hesap Değiştir').click()""")
        self.gate()


@contextmanager
def launch(exe, profile, extra_args=(), stderr=subprocess.DEVNULL, remembered=False, namespace='turkcord', language='tr'):
    with socket.socket() as available:
        available.bind(('127.0.0.1', 0))
        port = available.getsockname()[1]
    command = [str(exe), f'--test-profile={profile}', f'--remote-debugging-port={port}',
               '--remote-debugging-address=127.0.0.1', '--capture-self-only', '--mute-audio', *extra_args]
    proc = subprocess.Popen(command, stdout=subprocess.DEVNULL, stderr=stderr)
    client = None
    try:
        deadline = time.monotonic() + 18
        while time.monotonic() < deadline and proc.poll() is None:
            try:
                pages = json.load(urlopen(f'http://127.0.0.1:{port}/json/list', timeout=1))
                page = next(p for p in pages if (p['url'].startswith('app://') and p['url'].endswith('/index.html') if remembered else p['url'] == f'app://login.{namespace}/login.html'))
                break
            except (OSError, StopIteration):
                time.sleep(.12)
        else:
            raise RuntimeError('The packaged login window did not appear')
        client = websocket.create_connection(page['webSocketDebuggerUrl'], timeout=8, suppress_origin=True)
        window = Window(client, namespace)
        window.process_id = proc.pid
        if not remembered:
            window.gate()
        # Existing interaction checks address Turkish UI labels; locale tests choose their own language.
        if language and window.js('typeof window.desktop?.setLanguage === "function"'):
            window.js('desktop.setLanguage(' + json.dumps(language) + ')')
            window.wait('document.documentElement?.lang === ' + json.dumps(language))
        yield window
    finally:
        if client:
            try:
                client.send(json.dumps(dict(id=90001, method='Runtime.evaluate', params=dict(
                    expression="setTimeout(()=>desktop.windowAction('quit'),0)"))))
            except (OSError, websocket.WebSocketException):
                pass
            finally:
                client.close()
        try:
            proc.wait(timeout=6)
        except subprocess.TimeoutExpired:
            proc.terminate()
            proc.wait(timeout=5)


def verify(exe):
    passed = []
    first, next_password, second = [secrets.token_urlsafe(24) for _ in range(3)]
    with tempfile.TemporaryDirectory(prefix='turkcord-qa-login-') as temp:
        profile = Path(temp)
        with launch(exe, profile) as w:
            assert w.js('desktop.accountStatus()') == dict(hasUsers=False, hasLegacy=False)
            passed.append('Empty first launch is locked and denies account and history IPC')
            w.form('qa.one', first, 'QA One')
            a = w.workspace('qa.one')
            w.js("localStorage.setItem('qa-auth-origin','owner one')")
            w.switch()
            w.form('qa.one', second)
            w.wait("document.querySelector('#error')?.textContent.includes('hatalı')")
            assert w.js("desktop.accountStart().then(()=>false,()=>true)")
            passed.append('A wrong password keeps the existing profile locked')
            w.js("document.querySelector('[data-mode=create]').click()")
            w.form('qa.two', second, 'QA Two')
            b = w.workspace('qa.two')
            assert a['peerId'] != b['peerId'] and a['id'] != b['id']
            assert w.js("localStorage.getItem('qa-auth-origin')") is None
            w.js("localStorage.setItem('qa-auth-origin','owner two')")
            w.switch()
            w.form('qa.one', first)
            assert w.workspace('qa.one') == a
            assert w.js("localStorage.getItem('qa-auth-origin')") == 'owner one'
            passed.append('UI switching requires login and isolates two portable browser storage origins')
            w.js("""document.querySelector('[aria-label="Kullanıcı Ayarları"]').click()""")
            w.js("""[...document.querySelectorAll('button')].find(x=>x.textContent.trim()==='Şifreyi değiştir').click()""")
            fields = json.dumps([first, next_password, next_password])
            w.js("(() => {const dialog=document.querySelector('.st-dialog');"
                 "const fields=dialog.querySelectorAll('input[type=password]');"
                 + fields + ".forEach((value,i)=>fields[i].value=value);dialog.requestSubmit();})()")
            w.wait("!document.querySelector('.st-dialog')")
            passed.append('Account settings accepts the current password and saves a changed password')
        with launch(exe, profile) as w:
            w.form('qa.one', first)
            w.wait("document.querySelector('#error')?.textContent.includes('hatalı')")
            w.form('qa.one', next_password)
            assert w.workspace('qa.one') == a
            assert w.js("localStorage.getItem('qa-auth-origin')") == 'owner one'
            passed.append('A process restart locks again and only the changed password opens the persistent profile')
            w.switch()
            w.form('qa.two', second)
            assert w.workspace('qa.two') == b
            assert w.js("localStorage.getItem('qa-auth-origin')") == 'owner two'
            passed.append('The second profile retains its own history origin across process restart')
    return passed


def verify_language(exe):
    passed = []
    with tempfile.TemporaryDirectory(prefix='turkcord-qa-language-') as temp:
        profile = Path(temp)
        with launch(exe, profile, language=None, extra_args=('--background-test-window',)) as window:
            assert window.js("desktop.language() === 'en' && document.querySelector('#gate-language option').value === 'en'")
            english_title = window.js("document.querySelector('#gate-title').textContent")
            assert english_title == 'Sign in', english_title
            window.js("document.querySelector('[data-mode=create]').click()")
            window.js("document.querySelector('[name=name]').value = 'Draft'")
            locale_dir = exe.parent / 'resources/app/app/locales'
            available = window.js("Array.from(document.querySelector('#gate-language').options, option => option.value)")
            assert set(available) == {file.stem for file in locale_dir.glob('*.json')}
            window.command('Emulation.setDeviceMetricsOverride', width=690, height=540, deviceScaleFactor=1, mobile=False)
            try:
                for code in available:
                    catalog = json.loads((locale_dir / (code + '.json')).read_text(encoding='utf-8'))
                    window.js("(() => {const picker = document.querySelector('#gate-language'); picker.value = " +
                              json.dumps(code) + "; picker.dispatchEvent(new Event('change'));})()")
                    window.wait("document.documentElement?.lang === " + json.dumps(code))
                    for selector, key in [('#gate-title', 'Yerel profil oluştur'), ('.password-field label', 'Parola')]:
                        value = window.js("document.querySelector(" + json.dumps(selector) + ").textContent")
                        assert value == catalog.get(key, key), (code, key, value)
                    assert window.js("document.querySelector('[name=name]').value") == 'Draft'
                    assert window.js("document.documentElement.scrollWidth <= innerWidth + 1"), code
                    assert window.js("document.querySelector('#gate-language').getBoundingClientRect().right <= innerWidth + 1"), code
            finally:
                window.command('Emulation.clearDeviceMetricsOverride')
            passed.append(f'All {len(available)} languages show their shipped sign-up title and password label, preserve typed input, and fit a 690px desktop window')
            window.js("""const picker = document.querySelector('#gate-language');
                         picker.value = 'de'; picker.dispatchEvent(new Event('change'));""")
            window.wait("document.documentElement?.lang === 'de' && desktop.language() === 'de'")
            assert window.js("document.querySelector('[name=name]').value") == 'Draft'
            assert window.js("document.querySelector('#gate-title').textContent") == 'Lokales Profil erstellen'
            passed.append('English is the default; changing login language preserves entered fields')
            window.form('qa.language', secrets.token_urlsafe(24), 'QA Language')
            window.wait("location.pathname === '/index.html' && document.documentElement?.lang === 'de'")
            window.js("import('./settings.js').then(m => { m.openSettings({section:'language'}); })")
            window.wait("document.querySelector('[data-language]')?.value === 'de'")
            window.js("""const choice = document.querySelector('[data-language]');
                         choice.value = 'fr'; choice.dispatchEvent(new Event('change'));""")
            window.wait("document.documentElement.lang === 'fr' && desktop.language() === 'fr'")
            assert window.js("document.querySelector('.st-modal [data-language]').value") == 'fr'
            passed.append('The workspace inherits the login language and switches in place in settings')
        with launch(exe, profile, language=None, extra_args=('--background-test-window',)) as window:
            assert window.js("desktop.language() === 'fr' && document.querySelector('#gate-language').value === 'fr'")
            passed.append('The selected language persists across desktop restarts')
        prefs_file = profile / 'desktop.json'
        prefs = json.loads(prefs_file.read_text(encoding='utf-8'))
        prefs.pop('language')
        prefs_file.write_text(json.dumps(prefs), encoding='utf-8')
        with launch(exe, profile, language=None, extra_args=('--background-test-window',)) as window:
            assert window.js("desktop.language() === 'tr' && document.querySelector('#gate-language').value === 'tr'")
            passed.append('An existing profile without a language preference keeps Turkish')
    return passed


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--exe', type=Path, default=DEFAULT_EXE)
    parser.add_argument('--report', type=Path)
    parser.add_argument('--language-only', action='store_true', help='Check only language selection and migration')
    args = parser.parse_args()
    exe = args.exe.resolve(strict=True)
    checks = [] if args.language_only else verify(exe)
    checks.extend(verify_language(exe))
    result = json.dumps(dict(executable=args.exe.name, checks=checks, passed=len(checks)), indent=2)
    if args.report:
        args.report.write_text(result+'\n', encoding='utf-8')
    print(result)
