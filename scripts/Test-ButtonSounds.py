"""Verify packaged button audio on an isolated Windows desktop with a disposable profile."""
import argparse
import json
import os
from pathlib import Path
import re
import runpy
import secrets
import sys
import tempfile
import time

desktop = runpy.run_path(str(Path(__file__).with_name('Test-DynamicFloating.py')))
login = desktop['qa'].qa
SAMPLE = re.compile(r'/assets/wood/([a-z]+)-\d+\.wav')
GROUPS = ['tap', 'navigate', 'open', 'close', 'on', 'off', 'confirm', 'tool']
SETTINGS = 'button[aria-label="Kullanıcı Ayarları"]'
VOLUME = 'input[aria-label="Düğme sesleri"]'


def observe(window):
    # The login document and workspace have separate players. Forward the real
    # play promise untouched and check that Chromium actually decoded the WAV.
    window.js("""(() => {
        window.sounds = [];
        const play = HTMLMediaElement.prototype.play;
        HTMLMediaElement.prototype.play = function (...args) {
            const started = play.apply(this, args);
            if (this instanceof HTMLAudioElement && this.src.endsWith('.wav')) {
                const entry = {path: new URL(this.src).pathname, local: this.src.startsWith('app://'),
                               volume: this.volume};
                sounds.push(entry);
                this.addEventListener('ended', () => entry.finished = true, {once: true});
                started.then(() => entry.decoded = this.duration > 0 && this.readyState >= 2,
                             error => entry.error = error.name);
            }
            return started;
        };
    })()""")


def click(window, selector, text=None):
    query = """(() => {
        const node = [...document.querySelectorAll(SEL)].find(e => !LABEL || e.textContent.trim() === LABEL);
        if (!node) return null;
        node.scrollIntoView({block: 'center', behavior: 'instant'});
        const r = node.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2;
        return r.width && r.height && node.contains(document.elementFromPoint(x,y)) ? {x,y} : null;
    })()""".replace('SEL', json.dumps(selector)).replace('LABEL', json.dumps(text))
    window.wait(query)
    position = window.js(query)
    for event in ('mousePressed', 'mouseReleased'):
        window.command('Input.dispatchMouseEvent', type=event, **position, button='left',
                       buttons=int(event == 'mousePressed'), clickCount=1)


def sound(window, selector, text=None):
    window.js('sounds.length = 0')
    click(window, selector, text)
    window.wait("sounds.some(entry => entry.finished || entry.error)")
    entries = window.js('sounds')
    assert len(entries) == 1, (selector, entries)
    sample = entries[0]
    assert sample['local'] and sample.get('decoded') and sample.get('finished') and sample['volume'] > 0, (selector, sample)
    match = SAMPLE.fullmatch(sample['path'])
    assert match, (selector, sample)
    return match.group(1)


def check_pack(window, executable):
    assets = executable.parent / 'resources/app/app/assets/wood'
    paths = sorted('/assets/wood/' + file.name for file in assets.glob('*.wav'))
    groups = {match[1] for path in paths if (match := SAMPLE.fullmatch(path))}
    assert groups == set(GROUPS), groups
    # Load less common actions without triggering an invitation, call or chat.
    failed = window.js("""Promise.all(PATHS.map(path => new Promise(resolve => {
        const audio = new Audio();
        audio.onloadeddata = () => resolve(audio.duration > 0 ? null : path);
        audio.onerror = () => resolve(path);
        audio.preload = 'auto';
        audio.src = path;
    }))).then(results => results.filter(Boolean))""".replace('PATHS', json.dumps(paths)))
    assert not failed, ('Undecodable samples', failed)
    return len(paths)


def verify(executable):
    with tempfile.TemporaryDirectory(prefix='turkcord-clicks-') as profile, \
            login.launch(executable, Path(profile)) as window:
        observe(window)
        enabled = sound(window, '.password-toggle')
        disabled = sound(window, '.password-toggle')
        assert (enabled, disabled) == ('on', 'off'), (enabled, disabled)
        window.form('click.qa', secrets.token_urlsafe(27), 'Test')
        window.workspace('click.qa')
        click(window, '[data-space=defer]')
        decoded = check_pack(window, executable)
        observe(window)
        opened = sound(window, SETTINGS)
        navigation = sound(window, '.st-navitem', 'Bildirimler')
        preview = [sound(window, 'button[aria-label="Düğme sesini dinle"]') for _ in GROUPS]
        assert preview == GROUPS, preview
        closed = sound(window, '.st-close')
        assert (opened, navigation, closed) == ('open', 'navigate', 'close'), (opened, navigation, closed)

        # The Home key changes the real range control and persists its new value.
        sound(window, SETTINGS)
        sound(window, '.st-navitem', 'Bildirimler')
        window.js('document.querySelector(' + json.dumps(VOLUME) + ').focus()')
        for event in ('keyDown', 'keyUp'):
            window.command('Input.dispatchKeyEvent', type=event, key='Home', code='Home',
                           windowsVirtualKeyCode=36)
        window.wait("document.querySelector('[aria-label=\"Düğme sesini dinle\"]').disabled")
        window.js('sounds.length = 0')
        click(window, '.st-close')
        window.wait("!document.querySelector('.st-close')")
        time.sleep(.25)
        assert window.js('sounds.length') == 0, 'Muted close played a sound'
        return {'result': 'pass', 'login': [enabled, disabled], 'settings': [opened, navigation, closed],
                'preview': preview, 'muted': True, 'decoded': decoded}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--exe', type=Path, default=login.DEFAULT_EXE)
    parser.add_argument('--output', type=Path)
    parser.add_argument('--child', type=Path, help=argparse.SUPPRESS)
    options = parser.parse_args()
    os.environ['TURKCORD_RELAY_MODE'] = 'disabled'
    if options.child:
        try:
            report = verify(options.exe.resolve(strict=True))
        except Exception as error:
            report = {'result': 'failed', 'failure': repr(error)}
        options.child.write_text(json.dumps(report, indent=2) + '\n', encoding='utf-8')
        sys.exit(0 if report['result'] == 'pass' else 1)
    with tempfile.TemporaryDirectory(prefix='turkcord-audio-report-') as tmp:
        result = Path(tmp) / 'result.json'
        code = desktop['on_isolated_desktop'](
            [sys.executable, '-B', str(Path(__file__).resolve()), '--exe', str(options.exe.resolve()),
             '--child', str(result)], timeout=100)
        if result.exists():
            output = result.read_text(encoding='utf-8')
            print(output.strip())
            if options.output:
                options.output.write_text(output, encoding='utf-8')
        sys.exit(code)
