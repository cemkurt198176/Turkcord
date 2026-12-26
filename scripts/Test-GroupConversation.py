"""Verify independent group DMs and calls using three disposable local profiles."""
from contextlib import ExitStack
from pathlib import Path
import importlib.util
import os
import secrets
import tempfile

spec = importlib.util.spec_from_file_location('spaces', Path(__file__).with_name('Test-PeerSpaceUI.py'))
ui = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ui)
qa = ui.qa


def exercise():
    with tempfile.TemporaryDirectory(prefix='turkcord-group-') as tmp, ExitStack() as stack:
        password = secrets.token_urlsafe(27)
        peers = [stack.enter_context(qa.opened(qa.qa.DEFAULT_EXE, Path(tmp)/label, label, password))
                 for label in ('group.alfa', 'group.bravo', 'group.charlie')]
        owner, *guests = peers
        for peer in peers:
            ui.click(peer, '[data-space=defer]')
        for guest in guests:
            qa.befriend(owner, guest)
        owner.wait("import('./social-service.mjs').then(m=>Object.values(m.getSocialService().read().relations).filter(state=>state==='friend').length===2)")
        ui.click(owner, '[data-social=group]')
        owner.wait("document.querySelectorAll('[data-form=group] input[type=checkbox]').length === 2")
        owner.js("""(() => {
            const form = document.querySelector('[data-form=group]');
            form.elements.namedItem('name').value = 'Weekend';
            for (const check of form.querySelectorAll('input[type=checkbox]')) check.checked = true;
            form.requestSubmit();
        })()""")
        owner.wait("document.querySelector('.sh-header strong')?.textContent.includes('Weekend')")
        for guest in guests:
            ui.click(guest, '[data-social=tab][data-key=pending]')
            ui.click(guest, '[data-social=join-peer-room]')
            guest.wait("document.querySelector('.sh-header strong')?.textContent.includes('Weekend')")
        print('Group created and both invitations accepted', flush=True)
        for index, sender in enumerate(peers):
            text = 'Message ' + str(index) + ' ' + secrets.token_hex(4)
            ui.set_and_submit(sender, 'form.sh-composer', 'body', text)
            for receiver in peers:
                qa.eventually(lambda: ui.in_timeline(receiver, text), 'group chat delivery')
        print('All three participants exchanged messages without a space', flush=True)
        for peer in peers:
            peer.js("""globalThis.connections = [];
                const Original = RTCPeerConnection;
                globalThis.RTCPeerConnection = class extends Original {
                    constructor(...args){ super(...args); connections.push(this); }
                }; true""")
        ui.click(owner, '[data-social=call]')
        for guest in guests:
            ui.click(guest, '[aria-label="Sesli arama daveti"] .primary')
        for peer in peers:
            peer.wait("document.querySelectorAll('.call-tile[data-call-connected=true]').length === 3")
            peer.wait("import('./calls.js').then(m=>!!m.call.mic)")
        # Synthetic mics can be silent. Send a constant test tone over the real
        # negotiated audio lane and check remote name activity on every client.
        for peer in peers:
            peer.js("""(async()=>{
                const {call}=await import('./calls.js');
                const {localCall}=await import('./peer-runtime.js');
                const ctx=new AudioContext(), oscillator=ctx.createOscillator();
                const out=ctx.createMediaStreamDestination();
                oscillator.connect(out); oscillator.start(); await ctx.resume();
                globalThis.signal={ctx,oscillator,out};
                localCall('dm/'+call.info.id,{voice:out.stream.getAudioTracks()[0]});
                globalThis.originalCalls=connections.filter(pc=>pc.connectionState==='connected');
                return true;
            })()""")
        for peer in peers:
            peer.wait("!!document.querySelector('.call-tile.speaking:not([data-feed^=\"self:\"]) .tile-label')")
        print('Three users connected with remote speaker labels', flush=True)
        qa.befriend(*guests)
        group = next(row for row in qa.invoke(owner, 'rooms') if row['type']=='group')
        qa.invoke(owner, 'publishRoom', dict(source=group['source'], channel='group',
                  type='group', title='Weekend plans', name='Weekend plans', members=group['members']))
        for guest in guests:
            qa.eventually(lambda: any(r['title']=='Weekend plans' for r in qa.invoke(guest,'rooms')),
                          'new group revision received')
        for peer in peers:
            assert peer.js("""originalCalls.length===2 && originalCalls.every(pc=>pc.connectionState==='connected')
                && connections.length===2"""), 'A peer connection restarted during a social change'
        print('All six WebRTC endpoints survived a friend request and a room update')


if __name__ == '__main__':
    os.environ['TURKCORD_RELAY_MODE'] = 'disabled'
    os.environ.pop('TURKCORD_TEST_COORDINATION_URL', None)
    exercise()
