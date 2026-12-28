"""Verify character selection, local persistence, and speaking portraits in a portable build."""
import argparse
import importlib.util
import json
import os
from pathlib import Path
import secrets
import tempfile


spec = importlib.util.spec_from_file_location('peer_qa', Path(__file__).with_name('Test-EmbeddedPeers.py'))
peer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(peer)
qa = peer.qa


def click(window, selector):
    target = 'document.querySelector(' + json.dumps(selector) + ')'
    window.wait(target + ' && !' + target + '.disabled')
    window.js(target + '.click()')


def open_picker(window):
    window.js("import('./settings.js').then(m=>{m.openSettings({section:'profile'});})")
    click(window, '.st-choose-character')
    window.wait("document.querySelectorAll('.char-roster [data-character]').length === 54")


OUTFIT = """Promise.all([import('./state.js'), import('./characters/catalogue.mjs')])
    .then(([state, catalogue]) => catalogue.outfitFromAvatar(state.getProfile().avatar))"""


def customize(window):
    open_picker(window)
    window.js("""const input = document.querySelector('.char-search input');
        input.value = 'Ember'; input.dispatchEvent(new Event('input'))""")
    assert window.js("document.querySelectorAll('.char-roster [data-character]:not([hidden])').length") == 1
    click(window, '.char-roster [data-character="Ember"]')
    click(window, '#char-tab-1')
    click(window, '.char-items button:nth-child(2)')
    click(window, '.char-swatches button:nth-child(3)')
    window.js("""const color = document.querySelector('.char-background input');
        color.value = '#49686f'; color.dispatchEvent(new Event('input'))""")
    click(window, '.char-talk')
    window.wait("document.querySelector('.char-talk')?.getAttribute('aria-pressed') === 'true'")
    click(window, '.character-studio [type=submit]')
    window.wait("!document.querySelector('.character-studio')")
    assert window.js(OUTFIT) == {'id': 1, 'gear': [49, 0, 0, 0, 0], 'bg': '#49686f'}
    assert window.js("""import('./state.js').then(async m=>{
        const avatar=m.getProfile().avatar;
        const image=new Image(); image.src=avatar; await image.decode();
        return avatar.startsWith('data:image/webp;base64,') && avatar.length<=48000 &&
            image.naturalWidth===image.naturalHeight && image.naturalWidth>=256;
    })""")
    print('PASS 54-character picker, filtered choice, headwear, tint, background, preview and portable still')


def render_call(window, sender):
    # Use the normal renderer and equivalent meter notifications without opening a
    # microphone, placing a real call, or contacting any other application.
    window.js("""(async()=>{
        const {createCallViewer}=await import('./call-view.js');
        const {contacts}=await desktop.peer.run('status');
        const profile=contacts.find(contact=>contact.id===SENDER).profile;
        const stage=document.createElement('section');
        stage.className='call-stage'; stage.id='character-qa-stage';
        document.body.append(stage);
        const item={key:'fixture:camera',lane:'camera',name:'Avatar QA',user:profile,
            connected:true,stream:null,speaking:0};
        const viewer=createCallViewer({sources:()=>[item],redraw:()=>viewer.layout(stage)});
        viewer.layout(stage);
        window.characterQA={stage,item,viewer};
    })()""".replace('SENDER', json.dumps(sender)))
    tile = '#character-qa-stage .call-tile'
    window.wait(f"""document.querySelector('{tile} .feed-hit [data-character="Ember"] canvas')?.dataset.motion==='rest'""")
    window.js("""characterQA.item.speaking=.2; characterQA.viewer.updateMedia()""")
    mouth = f"document.querySelector('{tile} .feed-hit .call-character canvas')"
    window.wait(mouth + "?.dataset.motion==='talk'")
    pose = window.js(mouth + '.dataset.pose')
    window.wait(mouth + '.dataset.pose !== ' + json.dumps(pose))
    window.js("""characterQA.item.speaking=0; characterQA.viewer.updateMedia()""")
    window.wait(mouth + "?.dataset.pose==='0'")
    window.js("""const sample=document.createElement('canvas');
        sample.width=96;sample.height=72;
        sample.getContext('2d').fillRect(0,0,96,72);
        characterQA.item.stream=sample.captureStream(1);
        characterQA.viewer.layout(characterQA.stage)""")
    window.wait(f"""!!document.querySelector('{tile} .feed-hit > video') &&
        !!document.querySelector('{tile} .tile-label [data-character="Ember"]')""")
    window.js("""characterQA.item.stream.getTracks().forEach(t=>t.stop());
        characterQA.item.stream=null; characterQA.item.user={name:'Ordinary profile'};
        characterQA.viewer.layout(characterQA.stage)""")
    window.wait(f"""!!document.querySelector('{tile} .call-avatar') &&
        !document.querySelector('{tile} .call-character')""")
    print('PASS camera-off rest and advancing speech poses, camera-on video and character badge, ordinary avatar fallback')


def verify(exe):
    with tempfile.TemporaryDirectory(prefix='turkcord-character-qa-') as scratch:
        profile = Path(scratch) / 'sender'
        handle, password = 'avatar.qa', secrets.token_urlsafe(24)
        args = ['--background-test-window']
        with qa.launch(exe, profile, args) as window:
            window.form(handle, password, 'Avatar QA')
            window.workspace(handle)
            customize(window)
        with qa.launch(exe, profile, args) as window:
            window.form(handle, password)
            window.workspace(handle)
            open_picker(window)
            assert window.js("document.querySelector('.char-roster [aria-checked=true]').dataset.character") == 'Ember'
            assert window.js("document.querySelector('.char-background input').value") == '#49686f'
            click(window, '.char-roster [data-character="Nova"]')
            click(window, '.char-close')
            assert window.js(OUTFIT) == {'id': 1, 'gear': [49, 0, 0, 0, 0], 'bg': '#49686f'}
            click(window, '.st-close')
            print('PASS restart restores outfit and cancel preserves saved character')
            with peer.opened(exe, Path(scratch) / 'receiver', 'avatar.peer', password) as receiver:
                sender = peer.invoke(window, 'status')['id']
                peer.invoke(window, 'request', peer.invoke(receiver, 'status')['addressCode'])
                peer.eventually(lambda: (peer.contact(receiver, sender) or {}).get('state') == 'incoming',
                                'addressed friend request')
                peer.invoke(receiver, 'accept', sender)
                original = window.js("import('./state.js').then(m=>m.getProfile().avatar)")
                peer.eventually(lambda: (peer.contact(receiver, sender).get('profile') or {}).get('avatar') == original,
                                'unchanged character portrait and outfit delivered to the friend')
                print('PASS second local peer receives the entire saved portrait and animated outfit')
                render_call(receiver, sender)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--exe', type=Path, default=qa.DEFAULT_EXE)
    os.environ['TURKCORD_RELAY_MODE'] = 'disabled'
    verify(parser.parse_args().exe.resolve())
