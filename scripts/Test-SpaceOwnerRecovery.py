"""Reproduce loss of an owner's sidebar and channel cache in two disposable packaged clients."""
import argparse
import importlib.util
import json
import os
from pathlib import Path
import secrets
import sqlite3
import tempfile

spec = importlib.util.spec_from_file_location('space_ui', Path(__file__).with_name('Test-PeerSpaceUI.py'))
ui = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ui)
qa = ui.qa


def has_element(window, selector):
    return window.js('!!document.querySelector(' + json.dumps(selector) + ')')


def clear_sidebar(window, source):
    window.js("""(id => {
        const socialKey = 'turkcord.social.v1', indexKey = 'turkcord.v1.servers';
        const social = JSON.parse(localStorage.getItem(socialKey));
        delete social.serverInfo[id];
        (social.membershipVersions ??= {})[id] = 1;
        localStorage.setItem(socialKey, JSON.stringify(social));
        const index = JSON.parse(localStorage.getItem(indexKey));
        localStorage.setItem(indexKey, JSON.stringify(index.filter(server => server.id !== id)));
    })(""" + json.dumps(source) + ")")


def remove_synthetic_policy_copies(directory, scopes):
    # Called only after both temporary clients exit. Simulate a pre-checkpoint profile
    # whose member has the only remaining copy of its owner's signed policies.
    rooms_file, = directory.rglob('rooms-*.sqlite')
    identity_file, = directory.rglob('identity.sqlite')
    for path, tables in [(rooms_file, ('rooms', 'deliveries')),
                         (identity_file, ('authored_rooms', 'owner_hints'))]:
        assert path.resolve().is_relative_to(directory.resolve())
        db = sqlite3.connect(path)
        try:
            with db:
                for table in tables:
                    db.executemany(f'DELETE FROM {table} WHERE scope=?', [(key,) for key in scopes])
        finally:
            db.close()


def run(exe):
    password = secrets.token_urlsafe(27)
    title = 'QA game ' + secrets.token_hex(4)
    rail = '[aria-label="' + title + '"]'
    owner_controls = '.sh-server-head [data-social=invite]'
    new_channel = '.sh-channel-heading [data-social=new-channel]'
    first = 'Before cache loss ' + secrets.token_hex(6)
    second = 'After recovery ' + secrets.token_hex(6)
    with tempfile.TemporaryDirectory(prefix='turkcord-space-recovery-') as tmp:
        owner_dir = Path(tmp) / 'owner'
        member_dir = Path(tmp) / 'member'
        with qa.opened(exe, member_dir, 'game.member', password) as member:
            member.js("document.querySelector('.space-setup [aria-label=Kapat]')?.click()")
            with qa.opened(exe, owner_dir, 'game.owner', password) as owner:
                ui.click(owner, '[data-space=gaming]')
                ui.click(owner, '[data-space=friends-audience]')
                ui.set_and_submit(owner, '.space-setup form', 'name', title)
                channel_id = owner.js("document.querySelector('.sh-channel.selected').dataset.key")
                channel_button = '.sh-channel[data-key=' + json.dumps(channel_id) + ']'
                ui.set_and_submit(owner, 'form.sh-composer', 'body', first)
                qa.eventually(lambda: ui.in_timeline(owner, first), 'owner sees first channel message')
                qa.eventually(lambda: len(qa.invoke(owner, 'rooms')) == 4, 'four signed game channels')
                original = qa.invoke(owner, 'rooms')
                source = owner.js("JSON.parse(localStorage.getItem('turkcord.v1.servers'))[0].id")
                assert len({r['scope'] for r in original}) == 4 and has_element(owner, new_channel)
                qa.befriend(owner, member)
                member_id = qa.invoke(member, 'status')['id']
                owner.wait("import('./embedded-peers.js').then(m=>m.peerState().contacts.some(c=>c.state==='friend'))")
                ui.click(owner, owner_controls)
                ui.invite_friend(owner, qa.contact(owner, member_id)['actor'])
                ui.click(member, '[data-social=tab][data-key=pending]')
                ui.click(member, '[data-social=join-peer-room]')
                ui.click(member, rail)
                ui.click(member, channel_button)
                qa.eventually(lambda: ui.in_timeline(member, first), 'member opens original game-channel history')
                member_channel = next(r for r in qa.invoke(member, 'rooms') if r['channel'] == channel_id)
                assert not has_element(member, new_channel), 'member gained channel-management controls'
                clear_sidebar(owner, source)
            assert has_element(member, rail) and ui.in_timeline(member, first)
            print('Member still sees the game and its signed history after the owner exits.', flush=True)

        with qa.opened(exe, owner_dir, 'game.owner', password, new=False) as owner:
            rooms = qa.invoke(owner, 'rooms')
            owner_id = qa.invoke(owner, 'status')['id']
            assert {r['scope'] for r in rooms} == {r['scope'] for r in original}
            assert all(r['owner'] == owner_id for r in rooms)
            print('Restarted owner retains all four signed channel policies; member is offline.', flush=True)
            qa.eventually(lambda: has_element(owner, rail), 'game space restored to owner sidebar', timeout=12)
            ui.click(owner, rail)
            ui.click(owner, channel_button)
            qa.eventually(lambda: ui.in_timeline(owner, first), 'original channel and messages restored')
            assert has_element(owner, new_channel), 'owner lost channel-management controls'
            ui.set_and_submit(owner, 'form.sh-composer', 'body', second)
            with qa.opened(exe, member_dir, 'game.member', password, new=False) as member:
                ui.click(member, rail)
                ui.click(member, channel_button)
                qa.eventually(lambda: ui.in_timeline(member, second), 'new message reached the same channel after repair')
                assert not has_element(member, new_channel)
            print('Owner recovered the game, history and admin controls offline. Member reconnected and received the new message.', flush=True)
            clear_sidebar(owner, source)

        scopes = {r['scope'] for r in original}
        remove_synthetic_policy_copies(owner_dir, scopes)
        with qa.opened(exe, owner_dir, 'game.owner', password, new=False) as owner:
            assert not any(r['scope'] in scopes for r in qa.invoke(owner, 'rooms'))
            with qa.opened(exe, member_dir, 'game.member', password, new=False) as member:
                def peer_restored():
                    hints = [r for r in qa.invoke(owner, 'rooms') if r['scope'] in scopes]
                    return hints if {r['scope'] for r in hints} == scopes else None

                hints = qa.eventually(peer_restored, 'peer returned the original owner-signed rooms')
                assert all(r.get('recoveryPending') and r['members'] == [[owner_id, 63]] for r in hints)
                qa.eventually(lambda: has_element(owner, rail), 'peer-recovered game visible to owner')
                ui.click(owner, rail)
                ui.click(owner, channel_button)
                qa.eventually(lambda: ui.in_timeline(owner, first), 'owner reads original history before granting new access')
                ui.click(owner, '.sh-server-name')
                ui.click(owner, '[data-social=server-settings]')
                restore = "Array.from(document.querySelectorAll('.st-section button')).find(b => b.textContent === 'Kanal erişimini yeniden kur')"
                owner.wait('!!(' + restore + ')')
                owner.js('(' + restore + ').click()')
                ui.click(owner, '[role=alertdialog] .st-primary')
                qa.eventually(lambda: all(not r.get('recoveryPending') for r in qa.invoke(owner, 'rooms')),
                              'owner explicitly activated the recovered channels')
                owner.js("document.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true}))")
                ui.click(owner, rail)
                ui.click(owner, channel_button)
                qa.eventually(lambda: ui.in_timeline(owner, first), 'owner opens preserved history after confirming the recovered channels')
                restored = qa.invoke(owner, 'rooms')
                assert {r['scope'] for r in restored} == scopes
                assert all(r['members'] == [[owner_id, 63]] for r in restored)
                private = 'Owner-only after recovery ' + secrets.token_hex(6)
                ui.set_and_submit(owner, 'form.sh-composer', 'body', private)
                qa.eventually(lambda: ui.in_timeline(owner, private), 'private post written')
                dm_scope = qa.contact(owner, member_id)['scope']
                barrier = qa.send(owner, dm_scope, 'Recovery synchronization barrier')
                qa.eventually(lambda: qa.has(member, dm_scope, barrier), 'independent friend synchronization barrier')
                own_room = next(r for r in restored if r['channel'] == channel_id)
                msg_id = next(row['id'] for row in qa.journal(owner, 'project', own_room['local']) if row['text'] == private)
                assert member_channel['scope'] == own_room['scope']
                assert not qa.has(member, member_channel['local'], msg_id)
                print('Member returned four missing policies. After owner confirmation, original history reopened and newly written private text stayed on the owner.', flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--exe', type=Path, default=qa.qa.DEFAULT_EXE)
    args = parser.parse_args()
    os.environ['TURKCORD_RELAY_MODE'] = 'disabled'
    os.environ.pop('TURKCORD_TEST_COORDINATION_URL', None)
    run(args.exe.resolve())
