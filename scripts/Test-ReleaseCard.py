"""Exercise first launch and upgrades with packaged Windows clients and disposable profiles."""
import argparse
import importlib.util
import json
from pathlib import Path
import tempfile

spec = importlib.util.spec_from_file_location('local_login', Path(__file__).with_name('Test-LocalLogin.py'))
qa = importlib.util.module_from_spec(spec)
spec.loader.exec_module(qa)


def check(current, previous):
    flags = ['--background-test-window']
    opened = "document.querySelector('#whats-new-card')?.open === true"
    acknowledged = "desktop.updates.releaseNotes().then(notes => notes === null)"
    with tempfile.TemporaryDirectory(prefix='turkcord-release-card-') as directory:
        root = Path(directory)
        with qa.launch(current, root/'fresh', flags, language=None) as window:
            window.wait(acknowledged)
            assert not window.js(opened)
        for close_with_button in (True, False):
            profile = root/str(close_with_button)
            with qa.launch(previous, profile, flags, language='tr') as window:
                assert window.js('desktop.language()') == 'tr'
            with qa.launch(current, profile, flags, language=None) as window:
                window.wait(opened)
                assert window.js("document.querySelector('#whats-new-title').textContent") == 'Bu sürümde neler yeni?'
                assert window.js("document.querySelector('.release-label span').textContent") == 'v1.09'
                window.js("desktop.setLanguage('de')")
                window.wait("document.querySelector('#whats-new-title').textContent === 'Was ist neu?'")
                if close_with_button:
                    window.js("document.querySelector('#whats-new-card button').click()")
                    window.wait("!document.querySelector('#whats-new-card')")
                window.wait(acknowledged)
            with qa.launch(current, profile, flags, language=None) as window:
                window.wait(acknowledged)
                assert not window.js(opened)

        profile = root/'skipped'
        profile.mkdir()
        (profile/'desktop.json').write_text(json.dumps({'lastReleaseShown':'1.0.7', 'language':'en'}), encoding='utf-8')
        with qa.launch(current, profile, flags, language=None) as window:
            window.wait(opened)
            assert window.js("document.querySelector('.release-highlights h3').textContent") == 'v1.08'
            assert window.js("document.querySelector('.release-highlights').textContent.includes('in a call')")
            window.wait(acknowledged)
    print('Passed: fresh install, v1.08 upgrade, translated notes, dismissal, exit while open, relaunch, skipped release.')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--current', type=Path, required=True)
    parser.add_argument('--previous', type=Path, required=True)
    args = parser.parse_args()
    check(args.current.resolve(), args.previous.resolve())
