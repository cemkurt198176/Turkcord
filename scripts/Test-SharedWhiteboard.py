"""Verify an ephemeral shared-screen whiteboard across disposable, real Windows peers."""
import argparse
from contextlib import ExitStack
import importlib.util
import json
import os
from pathlib import Path
import secrets
import tempfile
import time
import uuid

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('space_ui', HERE / 'Test-PeerSpaceUI.py')
ui = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ui)
qa = ui.qa


def click(w, selector):
    ui.click(w, selector)


def member(w, other):
    return qa.contact(w, qa.invoke(other, 'status')['id'])['actor']


def voice_room(owner, guests):
    title = 'QA whiteboard ' + secrets.token_hex(4)
    click(owner, '[data-space=custom]')
    click(owner, '[data-space=friends-audience]')
    ui.set_and_submit(owner, '.space-setup form', 'name', title)
    room = qa.eventually(lambda: next((r for r in qa.invoke(owner, 'rooms') if r['type'] == 'voice'), None),
                         'owner creates the signed voice room')
    invited = []
    for guest in guests:
        guest.js("document.querySelector('.space-setup [aria-label=Kapat]')?.click()")
        qa.befriend(owner, guest)
        invited.append(member(owner, guest))
    qa.eventually(lambda:owner.js("""(async actors=>{
      const {peerState}=await import('./embedded-peers.js');
      return actors.every(actor=>peerState().contacts.some(c=>c.actor===actor&&c.state==='friend'));
    })(ACTORS)""".replace('ACTORS',json.dumps(invited))),'all accepted friends appear in the renderer projection')
    owner.js("import('./embedded-peers.js').then(m=>m.publishSpace("
             + json.dumps(room['source']) + ',' + json.dumps(invited) + '))')
    for guest in guests:
        qa.eventually(lambda: any(r['channel'] == room['channel'] for r in qa.invoke(guest, 'rooms')),
                      'signed voice invitation arrives')
        click(guest, '[data-social=tab][data-key=pending]')
        click(guest, '[data-social=join-peer-room]')
        click(guest, '[aria-label="' + title + '"]')
    return room


def join(w, room):
    w.js("""globalThis.qaBoardLinks=[];{
          const Native=RTCPeerConnection;
          globalThis.RTCPeerConnection=class extends Native{
            constructor(...args){super(...args);qaBoardLinks.push(this);}
          };
        } true""")
    click(w, '[data-social=channel][data-key="' + room['channel'] + '"]')
    w.wait("!!document.querySelector('.call-stage')")


def share_synthetic(w):
    """Use the ordinary source picker, but replace actual capture with generated video."""
    w.js("""(()=>{
      navigator.mediaDevices.getDisplayMedia=async ()=>{
        const c=document.createElement('canvas');c.width=640;c.height=360;
        const ctx=c.getContext('2d');let n=0;
        const draw=()=>{ctx.fillStyle='#32404e';ctx.fillRect(0,0,640,360);
          ctx.fillStyle='#d2e8ec';ctx.font='22px sans-serif';
          ctx.fillText('Synthetic whiteboard test — '+(n++),26,50);};
        draw();const timer=setInterval(draw,150);const stream=c.captureStream(8);
        stream.getVideoTracks()[0].addEventListener('ended',()=>clearInterval(timer),{once:true});
        globalThis.qaWhiteboardTrack=stream.getVideoTracks()[0];return stream;
      };
      return true;
    })()""")
    click(w, '.call-dock [aria-label="Ekran Paylaş"]')
    w.wait("!!document.querySelector('.share-source')")
    assert w.js("document.querySelectorAll('.share-source').length===1"), 'only the isolated test source is offered'
    click(w, '.share-source')
    w.wait("""!!document.querySelector('[data-feed="self:screen"]')""")
    # The video comes from our generated canvas, outside all Turkcord windows.
    w.js("import('./whiteboard-source.js').then(m=>m.bindWhiteboardSource(qaWhiteboardTrack,'generated',null))")
    w.wait("""!!document.querySelector('[data-feed="self:screen"] video')?.videoWidth""")


def wait_screen(w, actor):
    share = '[data-feed="' + actor + ':screen"]'
    watch = json.dumps(share + ' .stream-watch')
    w.wait("!!document.querySelector(" + watch + ")")
    assert not w.js("!!document.querySelector(" + json.dumps(share + ' video') + ")"), 'Unrequested video'
    click(w, share + ' .stream-watch')
    w.wait("!!document.querySelector(" + json.dumps('[data-feed="' + actor + ':screen"] video') + ")?.videoWidth")


def whiteboard_state(w, key):
    return w.js("import('./whiteboard.js').then(m=>m.whiteboardState(" + json.dumps(key) + "))")


def overlay(w, key):
    # Grid/focus overlays expose a tile owner. For fullscreen choose the active overlay.
    return '[data-feed="' + key + '"] .whiteboard-overlay'


def choose_tool(w, key, tool):
    base=overlay(w,key)
    collapse=base+' .wb-collapse'
    w.wait('!!document.querySelector('+json.dumps(collapse)+')')
    if w.js("document.querySelector("+json.dumps(collapse)+").getAttribute('aria-expanded')==='false'"):
        click(w,collapse)
    selector = base + ' [data-wb-tool="' + tool + '"]'
    click(w, selector)


def canvas_bounds(w, key):
    selector = overlay(w, key) + '[data-ready="true"]:not([hidden]) .wb-canvas'
    w.wait('!!document.querySelector(' + json.dumps(selector) + ')')
    return w.js("""(selector=>{
      const {x,y,width,height}=document.querySelector(selector).getBoundingClientRect();
      if(width<10||height<10)throw Error('Whiteboard canvas is not visible');
        return {x,y,width,height};
    })(SELECTOR)""".replace('SELECTOR', json.dumps(selector)))


def mouse(w, kind, bounds, point):
    x = bounds['x'] + bounds['width'] * point[0]
    y = bounds['y'] + bounds['height'] * point[1]
    buttons = 0 if kind == 'mouseReleased' else 1
    w.command('Input.dispatchMouseEvent', type=kind, x=x, y=y, button='left' if kind != 'mouseMoved' else 'none',
              buttons=buttons, clickCount=1 if kind != 'mouseMoved' else 0)


def drag(w, key, start, end, tool):
    choose_tool(w, key, tool)
    bounds = canvas_bounds(w, key)
    mouse(w, 'mousePressed', bounds, start)
    for i in range(1, 7):
        x = start[0] + (end[0] - start[0]) * i / 6
        y = start[1] + (end[1] - start[1]) * i / 6
        mouse(w, 'mouseMoved', bounds, (x, y))
    mouse(w, 'mouseReleased', bounds, end)


def open_toolbar(w,key):
    br=overlay(w,key)+' .wb-collapse'
    if w.js("document.querySelector("+json.dumps(br)+").getAttribute('aria-expanded')==='false'"):
        click(w,br)


def set_board_slider(w,key,field,value):
    open_toolbar(w,key)
    selector=overlay(w,key)+' input.'+field
    w.wait('!!document.querySelector('+json.dumps(selector)+')')
    return w.js("""(([selector,value])=>{
      const input=document.querySelector(selector);input.value=String(value);
      input.dispatchEvent(new Event('input',{bubbles:true}));
      input.dispatchEvent(new Event('change',{bubbles:true}));
      return Number(input.value);
    })(ARGS)""".replace('ARGS',json.dumps([selector,value])))


def select_brush_preset(w,key,preset,opacity):
    open_toolbar(w,key)
    root=overlay(w,key)
    assert w.js("""(s=>{
      const board=document.querySelector(s),tool=board.querySelector('[data-wb-tool=brush]');
      tool.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,button:2}));
      return !board.querySelector('[data-wb-brush-menu]') && tool.getAttribute('aria-expanded')==='true';
    })(SELECTOR)""".replace('SELECTOR',json.dumps(root)))
    w.wait('!!document.querySelector('+json.dumps(root+' [data-wb-brush="'+preset+'"]')+')')
    observed=w.js("""(s=>Array.from(document.querySelectorAll(s)).map(e=>({preset:e.dataset.wbBrush,
      icon:!!e.querySelector('svg,path,img,.wb-icon'),label:e.getAttribute('aria-label')||e.title||e.textContent})))(SELECTOR)""".replace('SELECTOR',json.dumps(root+' [data-wb-brush]')))
    assert len({v['preset'] for v in observed})==13 and all(v['icon'] and v['label'] for v in observed),observed
    click(w,root+' [data-wb-brush="'+preset+'"]')
    actual=set_board_slider(w,key,'wb-opacity',opacity)
    assert abs(actual-opacity)<.001,actual
    return observed


def ink_alpha(w,key):
    return w.js("""(s=>{
      const c=document.querySelector(s),data=c.getContext('2d').getImageData(0,0,c.width,c.height).data;
      let nonzero=0,total=0;for(let i=3;i<data.length;i+=4){if(data[i])nonzero++;total+=data[i];}
      return {pixels:nonzero,alpha:total,width:c.width,height:c.height};
    })(SELECTOR)""".replace('SELECTOR',json.dumps(overlay(w,key)+' .wb-canvas')))


def object_by_id(view,identity):
    return next((o for o in objects(view) if o['id']==identity),None)


def concurrent_strokes(a, a_key, b, b_key, report):
    choose_tool(a, a_key, 'pen')
    choose_tool(b, b_key, 'brush')
    report['availableBrushPresets']=select_brush_preset(b,b_key,'flat',.65)
    left = canvas_bounds(a, a_key)
    right = canvas_bounds(b, b_key)
    mouse(a, 'mousePressed', left, (.16, .40))
    mouse(b, 'mousePressed', right, (.60, .72))
    for i in range(1, 8):
        mouse(a, 'mouseMoved', left, (.16 + i * .025, .40 + i * .014))
        mouse(b, 'mouseMoved', right, (.60 + i * .025, .72 + i * .012))
    mouse(a, 'mouseReleased', left, (.335, .498))
    mouse(b, 'mouseReleased', right, (.775, .804))


def objects(state):
    return state['objects'] if state else []


def same_objects(windows, keys, count):
    views = [whiteboard_state(w, key) for w, key in zip(windows, keys)]
    if not all(view and view.get('ready') and len(objects(view)) == count for view in views):
        return None
    if len({(view['serial'], view['epoch'], view['revision']) for view in views}) != 1:
        return None
    # Stable canonical equality of committed drawing state, not just visible tool count.
    canonical = [json.dumps(sorted(objects(view), key=lambda obj: obj['id']), sort_keys=True) for view in views]
    return views[0] if len(set(canonical)) == 1 else None


def physical_click(w, selector):
    rect = w.js("""(selector=>{
      const {x,y,width,height}=document.querySelector(selector).getBoundingClientRect();
      return {x,y,width,height};
    })(SELECTOR)""".replace('SELECTOR', json.dumps(selector)))
    mouse(w, 'mousePressed', rect, (.5, .5))
    mouse(w, 'mouseReleased', rect, (.5, .5))


def click_point(w,key,p):
    rect=canvas_bounds(w,key)
    mouse(w,'mousePressed',rect,p)
    mouse(w,'mouseReleased',rect,p)


def write_board_text(w,key,text,outside=False):
    selector=overlay(w,key)+' textarea.wb-text-editor'
    w.wait('document.activeElement.matches('+json.dumps(selector)+')')
    assert w.js("""(()=>{
      const input=document.activeElement,box=input.getBoundingClientRect();
      const canvas=input.parentElement.querySelector('.wb-canvas').getBoundingClientRect();
      return !input.closest('form')&&Math.abs((box.x-canvas.x)/canvas.width-.60)<.01&&
        Math.abs((box.y-canvas.y)/canvas.height-.53)<.01;
    })()""")
    w.command('Input.dispatchKeyEvent',type='keyDown',key='a',code='KeyA',modifiers=2,windowsVirtualKeyCode=65)
    w.command('Input.dispatchKeyEvent',type='keyUp',key='a',code='KeyA',modifiers=2,windowsVirtualKeyCode=65)
    w.command('Input.insertText',text=text)
    if outside:
        click_point(w,key,(.2,.7))
    else:
        for kind in ('keyDown','keyUp'):
            w.command('Input.dispatchKeyEvent',type=kind,key='Enter',code='Enter',windowsVirtualKeyCode=13)
    w.wait('!document.querySelector('+json.dumps(selector)+')')


def canvas_has_ink(w,key):
    return w.js("""(sel=>{
      const canvas=document.querySelector(sel);
      const pixel=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;
      let n=0;for(let i=3;i<pixel.length;i+=4)if(pixel[i])n++;
      return n>30;
    })(SELECTOR)""".replace('SELECTOR',json.dumps(overlay(w,key)+' .wb-canvas')))


def send_old_epoch(w, owner, scope, frame, obj):
    data = {'kind': 'board', 'from': frame['to'], 'to': frame['from'],
            'packet': {'type': 'submit', 'serial': frame['packet']['serial'],
                       'epoch': frame['packet']['epoch'], 'op': str(uuid.uuid4()),
                       'edit': {'action': 'put', 'object': obj}}}
    return qa.invoke(w, 'signal', {'id': qa.invoke(owner, 'status')['id'],
                                  'scope': scope, 'data': data})


def local_scope(w, room):
    return next(row['local'] for row in qa.invoke(w, 'rooms') if row['channel'] == room['channel'])


def run(exe, report):
    with tempfile.TemporaryDirectory(prefix='turkcord-whiteboard-qa-') as tmp, ExitStack() as stack:
        folder = Path(tmp)
        password = secrets.token_urlsafe(27)
        a, b, c = [stack.enter_context(qa.opened(exe, folder / name, name, password))
                   for name in ('board.owner', 'board.editor', 'board.late')]
        for w in (a, b, c):
            w.js("import('./calls.js').then(m=>{if(m.floatingViewer?.enabled())m.floatingViewer.toggleEnabled()})")
            w.js("import('./media-engine.js').then(m=>m.updateMediaPreferences({profile:'studio'}))")
        room = voice_room(a, [b, c])
        a_key = 'self:screen'
        b_key = member(b, a) + ':screen'
        c_key = member(c, a) + ':screen'
        join(a, room)
        join(b, room)
        qa.eventually(lambda: a.js("qaBoardLinks.some(p=>p.connectionState==='connected')")
                      and b.js("qaBoardLinks.some(p=>p.connectionState==='connected')"), 'two voice peers connected', 45)
        measurements=[]
        for _ in range(3):
            measurements.extend(a.js("import('./peer-runtime.js').then(m=>m.otherCallers().map(p=>p.speaking))") or [])
            time.sleep(.2)
        report['syntheticRemoteSpeakingLevels'] = measurements
        if any(isinstance(level,(int,float)) and level>0 for level in measurements):
            report['passed'].append('A real WebRTC remote synthetic audio track reports nonzero speaking activity for floating-grid prioritization.')
        share_synthetic(a)
        wait_screen(b, member(b, a))
        assert not whiteboard_state(b, b_key), 'a viewer cannot see an active board before the owner enables it'
        b.js("""globalThis.qaBoardPackets=[];desktop.peer.on(e=>{
          if(e.type==='signal'&&e.data?.kind==='board')qaBoardPackets.push(e.data);
        });true""")
        click(a, '[data-whiteboard-toggle]')
        qa.eventually(lambda: same_objects((a, b), (a_key, b_key), 0), 'owner opens synchronized transparent overlay')
        for w,key in ((a,a_key),(b,b_key)):
            rect=canvas_bounds(w,key)
            assert abs(rect['width']/rect['height']-640/360)<.04, 'overlay must align with the generated 16:9 video'
        report['passed'].append('A real signed call carries a synthetic screen; only the sharer opens the shared whiteboard.')
        start = time.monotonic()
        concurrent_strokes(a, a_key, b, b_key, report)
        both = qa.eventually(lambda: same_objects((a, b), (a_key, b_key), 2), 'two simultaneous strokes converge')
        report['concurrentStrokesSyncMs'] = round((time.monotonic() - start) * 1000)
        assert all(canvas_has_ink(w,key) for w,key in ((a,a_key),(b,b_key)))
        report['passed'].append('Two independent peers draw at the same time and both materialize the same two committed objects.')
        brush=next(o for o in objects(both) if o['type']=='brush')
        assert brush.get('preset')=='flat' and abs(brush.get('opacity',0)-.65)<.002,brush
        icons=a.js("""(s=>Array.from(document.querySelectorAll(s)).map(e=>({tool:e.dataset.wbTool,
          icon:!!e.querySelector('svg,path,img,.wb-icon'),path:e.querySelector('svg path')?.getAttribute('d'),label:e.title||e.getAttribute('aria-label')})))(SELECTOR)""".replace('SELECTOR',json.dumps(overlay(a,a_key)+' [data-wb-tool]')))
        report['whiteboardToolIcons']=icons
        core=('pen','brush','highlighter','area-eraser','eraser')
        for name in core:
            assert any(row['tool']==name and row['icon'] and row['label'] for row in icons),(name,icons)
        assert len({row.get('path') for row in icons if row['tool'] in core})==len(core),'drawing controls reuse indistinct icon geometry'
        report['passed'].append('The labeled drawing-tool icons and brush-preset picker expose distinct brush choices, and the flat brush plus custom opacity persist in the synchronized stroke.')
        frame = qa.eventually(lambda: b.js("qaBoardPackets.find(p=>p.packet?.type==='commit') || null"),
                              'authenticated board frame received by the editor')
        # A room member who has not joined the live call cannot submit an edit.
        bad_object = {**objects(both)[0], 'id': str(uuid.uuid4())}
        send_old_epoch(c, a, local_scope(c, room), frame, bad_object)
        time.sleep(1.0)
        assert same_objects((a, b), (a_key, b_key), 2), 'an out-of-call member changed the whiteboard'
        report['passed'].append('A signed room member outside the active live call cannot inject an otherwise valid object edit.')
        # A third invited member joins after drawing and obtains the current session snapshot.
        join(c, room)
        wait_screen(c, member(c, a))
        qa.eventually(lambda: same_objects((a, b, c), (a_key, b_key, c_key), 2), 'late participant gets whiteboard snapshot', 50)
        report['passed'].append('A third participant joins after ink was created and receives the same board snapshot over the real peer link.')
        # Edit a stroke owned by the other peer and add a geometric shape.
        previous = json.dumps(objects(both), sort_keys=True)
        drag(b, b_key, (.24, .445), (.32, .57), 'select')
        edited = qa.eventually(lambda: (view if (view := same_objects((a, b, c), (a_key, b_key, c_key), 2))
                                       and json.dumps(objects(view), sort_keys=True) != previous else None),
                               'viewer moves the owner-created object')
        assert {obj['id'] for obj in objects(edited)} == {obj['id'] for obj in objects(both)}
        drag(c, c_key, (.43, .38), (.57, .51), 'rectangle')
        qa.eventually(lambda: same_objects((a, b, c), (a_key, b_key, c_key), 3), 'third participant adds a shape')
        report['passed'].append('A viewer moves an object created by the sharer; the original object ID persists, then another peer adds a rectangle.')
        # Both eraser modes target the exact viewer-authored brush, using real pointer gestures.
        committed=qa.eventually(lambda:same_objects((a,b,c),(a_key,b_key,c_key),3),'board stable before area erase')
        original=object_by_id(committed,brush['id'])
        midpoint=original['points'][len(original['points'])//2]
        choose_tool(a,a_key,'area-eraser')
        assert abs(set_board_slider(a,a_key,'wb-width',.028)-.028)<.002
        eraser_canvas=canvas_bounds(a,a_key)
        a.command('Input.dispatchMouseEvent',type='mouseMoved',x=eraser_canvas['x']+eraser_canvas['width']*midpoint[0],
                  y=eraser_canvas['y']+eraser_canvas['height']*midpoint[1],button='none',buttons=0)
        cursor_selector=overlay(a,a_key)+' .wb-eraser-cursor:not([hidden])'
        a.wait('!!document.querySelector('+json.dumps(cursor_selector)+')')
        diameter=a.js('document.querySelector('+json.dumps(cursor_selector)+').getBoundingClientRect().width')
        assert abs(diameter-.028*min(eraser_canvas['width'],eraser_canvas['height']))<3,diameter
        report['areaEraserPreviewDiameterCss']=diameter
        prior_alpha=ink_alpha(a,a_key)
        start=(midpoint[0]-.008,midpoint[1]-.012)
        end=(midpoint[0]+.008,midpoint[1]+.012)
        drag(a,a_key,start,end,'area-eraser')
        erased=qa.eventually(lambda:(v if (v:=same_objects((a,b,c),(a_key,b_key,c_key),3)) and
            object_by_id(v,brush['id']).get('erasures') else None),'area erase mask replicated to all peers')
        partial=object_by_id(erased,brush['id'])
        assert partial['points']==original['points'] and partial['id']==original['id'] and partial['preset']==original['preset']
        after_alpha=qa.eventually(lambda:(i if (i:=ink_alpha(a,a_key))['alpha']<prior_alpha['alpha'] and i['pixels']>0 else None),
                                  'partial area eraser removes actual rendered alpha while ink remains')
        report['areaErase']={'before':prior_alpha,'after':after_alpha,'maskCount':len(partial['erasures'])}
        report['passed'].append('The sized area eraser clips part of a remote-authored brush stroke while retaining the object ID, geometry and the untouched ink on all three peers.')
        open_toolbar(a,a_key)
        click(a,overlay(a,a_key)+' [data-wb-undo]')
        qa.eventually(lambda:(v if (v:=same_objects((a,b,c),(a_key,b_key,c_key),3)) and
            not object_by_id(v,brush['id']).get('erasures') else None),'undo restores original remote brush geometry and mask')
        open_toolbar(a,a_key)
        click(a,overlay(a,a_key)+' [data-wb-redo]')
        qa.eventually(lambda:(v if (v:=same_objects((a,b,c),(a_key,b_key,c_key),3)) and
            object_by_id(v,brush['id']).get('erasures')==partial['erasures'] else None),'redo restores the same partial erase mask')
        report['passed'].append('Undo and redo of a cross-author area erase restore the same mask state across all peers.')
        # Cross-author whole-object erase from an untouched endpoint of that brush.
        surviving=original['points'][1]
        drag(a,a_key,(surviving[0],surviving[1]),(surviving[0]+.008,surviving[1]+.008),'eraser')
        deleted=qa.eventually(lambda:same_objects((a,b,c),(a_key,b_key,c_key),2),'whole-object erase converges')
        assert object_by_id(deleted,brush['id']) is None
        report['passed'].append('The whole-object eraser removes the complete remote brush instead of only clipping the touched area; all peers converge.')
        choose_tool(b,b_key,'text')
        click_point(b,b_key,(.60,.53))
        write_board_text(b,b_key,'Synthetic note')
        written=qa.eventually(lambda:same_objects((a,b,c),(a_key,b_key,c_key),3),'typed text is replicated')
        text=next(obj for obj in objects(written) if obj['type']=='text')
        choose_tool(a,a_key,'text')
        click_point(a,a_key,(.61,.54))
        write_board_text(a,a_key,'Edited by sharer',outside=True)
        edited_text=qa.eventually(lambda:(v if (v:=same_objects((a,b,c),(a_key,b_key,c_key),3))
                    and any(obj.get('text')=='Edited by sharer' and obj['id']==text['id'] for obj in objects(v)) else None),
                   'other participant edits the same text object')
        assert all(canvas_has_ink(w,key) for w,key in zip((a,b,c),(a_key,b_key,c_key)))
        report['passed'].append('A viewer creates typed text and the sharer changes that existing text object; all peers render committed ink.')
        def history_probe():
            value=whiteboard_state(a,a_key)
            return {'revision':value['revision'],'canUndo':value['canUndo'],'canRedo':value['canRedo'],
              'text':object_by_id(value,text['id']),'ui':a.js("""(s=>{const el=document.querySelector(s);
                return {undoDisabled:el.querySelector('[data-wb-undo]').disabled,redoDisabled:el.querySelector('[data-wb-redo]').disabled,
                expanded:el.querySelector('.wb-collapse').getAttribute('aria-expanded'),tool:el.querySelector('.wb-collapse').dataset.wbCurrentTool};})(SELECTOR)""".replace('SELECTOR',json.dumps(overlay(a,a_key))))}
        report['textHistoryProbe']={'afterEdit':history_probe()}
        open_toolbar(a,a_key)
        undo=overlay(a,a_key)+' [data-wb-undo]'
        redo=overlay(a,a_key)+' [data-wb-redo]'
        a.wait('!document.querySelector('+json.dumps(undo)+').disabled')
        click(a,undo)
        qa.eventually(lambda:(v if (v:=same_objects((a,b,c),(a_key,b_key,c_key),3))
                    and any(obj.get('text')=='Synthetic note' and obj['id']==text['id'] for obj in objects(v)) else None),
                   'undo restores original remote-authored text')
        report['textHistoryProbe']['afterUndo']=history_probe()
        open_toolbar(a,a_key)
        a.wait('!document.querySelector('+json.dumps(redo)+').disabled')
        click(a,redo)
        time.sleep(.15)
        report['textHistoryProbe']['afterRedo']=history_probe()
        qa.eventually(lambda:(v if (v:=same_objects((a,b,c),(a_key,b_key,c_key),3))
                    and any(obj.get('text')=='Edited by sharer' and obj['id']==text['id'] for obj in objects(v)) else None),
                   'redo restores synchronized text edit')
        report['passed'].append('Undo and redo of a text edit converge on all peers while unrelated drawing objects remain untouched.')
        # Focus and fullscreen move the overlay with its stream; no duplicate or vanished board.
        click(b, '[data-feed="' + b_key + '"] .feed-hit')
        b.wait("!!document.querySelector(" + json.dumps('.call-spotlight[data-feed="' + b_key + '"] .whiteboard-overlay') + ")")
        physical_click(b, '.call-spotlight[data-feed="' + b_key + '"] .feed-tools [aria-label="Tam ekran"]')
        b.wait("!!document.fullscreenElement && !!document.fullscreenElement.querySelector('.whiteboard-overlay')")
        assert len(objects(whiteboard_state(b, b_key))) == 3
        b.js("document.exitFullscreen()")
        b.wait("!document.fullscreenElement")
        assert len(objects(whiteboard_state(b, b_key))) == 3
        report['passed'].append('The synchronized overlay follows the same shared video into focus, native fullscreen and back without losing committed objects.')
        # Close and reopen without a stale board or resurrected drawings.
        click(a, '[data-whiteboard-toggle]')
        qa.eventually(lambda: all(not whiteboard_state(w, key) for w, key in zip((a, b, c), (a_key, b_key, c_key))),
                      'owner clears the entire closed session')
        click(a, '[data-whiteboard-toggle]')
        qa.eventually(lambda: same_objects((a, b, c), (a_key, b_key, c_key), 0), 'new board starts empty')
        send_old_epoch(b, a, local_scope(b, room), frame, bad_object)
        time.sleep(1.0)
        assert same_objects((a, b, c), (a_key, b_key, c_key), 0), 'a previous sharing epoch repopulated a new board'
        report['passed'].append('The sharer closes the board, clearing it on all peers. A subsequently enabled board begins empty.')
        report['passed'].append('A stale edit from the previous authenticated sharing epoch cannot repopulate the new board.')
        presets={'pencil':'pen','ink':'pen','round':'brush','flat':'brush','calligraphy':'brush','marker':'highlighter',
                 'airbrush':'brush','spray':'brush','chalk':'brush'}
        report['presetTrials']=[]
        a.js("""globalThis.qaPresetEvents=[];globalThis.qaPresetErrors=[];
          for(const type of ['pointerdown','pointermove','pointerup','lostpointercapture','pointercancel'])document.addEventListener(type,e=>{
            if(qaPresetEvents.length<32)qaPresetEvents.push({type,target:String(e.target.className),x:e.clientX,y:e.clientY,button:e.button});},true);
          window.addEventListener('error',e=>{if(qaPresetErrors.length<10)qaPresetErrors.push(String(e.message));});true""")
        for i,(preset,expected_type) in enumerate(presets.items()):
            select_brush_preset(a,a_key,preset,.75)
            collapse=overlay(a,a_key)+' .wb-collapse'
            if a.js('document.querySelector('+json.dumps(collapse)+').getAttribute("aria-expanded")')=='true':
                click(a,collapse)
            row,col=divmod(i,3)
            canvas=canvas_bounds(a,a_key)
            planned=(.18+.26*col,.42+.17*row)
            alternatives=[planned,(.24,.6),(.4,.55),(.6,.65),(.3,.48)]
            probe=a.js("""(([rect,choices])=>choices.map(([x,y])=>({x,y,hits:Array.from({length:7},(_,i)=>document.elementFromPoint(rect.x+(x+i*.12/6)*rect.width,
                rect.y+(y+i*.02/6)*rect.height)?.className?.toString())})))(PARAMS)""".replace('PARAMS',json.dumps([canvas,alternatives])))
            selected=a.js("""(([base,preset,type])=>{const el=document.querySelector(base);return {
                presetSelected:el.querySelector('[data-wb-brush="'+preset+'"]').getAttribute('aria-pressed'),
                toolSelected:el.querySelector('[data-wb-tool="'+type+'"]').getAttribute('aria-pressed'),
                opacity:Number(el.querySelector('.wb-opacity').value)};})(ARGS)""".replace('ARGS',json.dumps([overlay(a,a_key),preset,expected_type])))
            trial={'preset':preset,'canvas':canvas,'paths':probe,'selection':selected,'countBefore':len(objects(whiteboard_state(a,a_key)))}
            report['presetTrials'].append(trial)
            assert selected['presetSelected']=='true' and selected['toolSelected']=='true' and abs(selected['opacity']-.75)<.002,selected
            assert trial['countBefore']==i,trial
            viable=next((v for v in probe if all('wb-canvas' in (hit or '') for hit in v['hits'])),None)
            assert viable,'No unobstructed drawing path for '+preset
            x,y=viable['x'],viable['y']
            trial['actualStart']=[x,y]
            a.js('qaPresetEvents=[];qaPresetErrors=[];true')
            mouse(a,'mousePressed',canvas,(x,y))
            for k in range(1,7):
                mouse(a,'mouseMoved',canvas,(x+.12*k/6,y+.02*k/6))
            mouse(a,'mouseReleased',canvas,(x+.12,y+.02))
            try:
                updated=qa.eventually(lambda:same_objects((a,b,c),(a_key,b_key,c_key),i+1),'replicate '+preset+' preset stroke')
                assert any(o.get('preset')==preset and o['type']==expected_type for o in objects(updated)),preset
            finally:
                trial['events']=a.js('qaPresetEvents')
                trial['errors']=a.js('qaPresetErrors')
                trial['states']=[{'revision':v['revision'],'presets':[o.get('preset') for o in objects(v)]} for v in
                                 (whiteboard_state(a,a_key),whiteboard_state(b,b_key),whiteboard_state(c,c_key))]
        report['presetStrokeTypes']={o['preset']:o['type'] for o in objects(updated)}
        assert all(canvas_has_ink(w,key) for w,key in zip((a,b,c),(a_key,b_key,c_key)))
        report['passed'].append('Every brush preset creates a synchronized stroke with its selected style and visible canvas ink in a new sharing epoch.')
        click(a,'.call-dock [aria-label="Ekran Paylaş"]')
        a.wait("[...document.querySelectorAll('.sg-pop button')].some(b=>b.textContent==='Yayını durdur')")
        a.js("[...document.querySelectorAll('.sg-pop button')].find(b=>b.textContent==='Yayını durdur').click()")
        qa.eventually(lambda:all(not whiteboard_state(w,key) for w,key in zip((a,b,c),(a_key,b_key,c_key))),
                      'ending the actual screen share discards the whiteboard')
        assert a.js("qaWhiteboardTrack.readyState==='ended'")
        report['passed'].append('Stopping the actual shared screen releases the captured synthetic track and clears the active board on every peer.')
        # A guest can own a board, but its signed room permission may later change.
        share_synthetic(b)
        guest_key=member(a,b)+':screen'
        wait_screen(a,member(a,b))
        click(b,'[data-whiteboard-toggle]')
        qa.eventually(lambda:same_objects((b,a),('self:screen',guest_key),0),'guest can open a board on its own screen')
        drag(b,'self:screen',(.25,.55),(.39,.68),'line')
        qa.eventually(lambda:same_objects((b,a),('self:screen',guest_key),1),'guest board synced to owner')
        a.js("""(async source=>{
          const {getSocialService}=await import('./social-service.mjs');
          const {publishSpace}=await import('./embedded-peers.js');
          getSocialService().change(s=>{
            const space=s.serverInfo[source];
            space.everyone={...space.everyone,stream:false};
          });
          await publishSpace(source);return true;
        })(SOURCE)""".replace('SOURCE',json.dumps(room['source'])))
        guest_id=qa.invoke(b,'status')['id']
        qa.eventually(lambda: not (dict(next(r for r in qa.invoke(b,'rooms') if r['channel']==room['channel'])['members'])[guest_id] & 32),
                      'guest receives signed removal of streaming permission')
        qa.eventually(lambda: b.js("qaWhiteboardTrack.readyState==='ended' && import('./calls.js').then(m=>!m.call.shared)")
                      and not whiteboard_state(b,'self:screen') and not whiteboard_state(a,guest_key),
                      'stream grant revocation terminates guest capture and removes its whiteboard',45)
        report['passed'].append('A signed owner revocation of a guest’s streaming permission releases that guest’s screen capture and discards its shared board.')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--exe', type=Path, default=qa.qa.DEFAULT_EXE)
    parser.add_argument('--output', type=Path, default=Path(tempfile.gettempdir())/'turkcord-peer-shared-whiteboard.json')
    options = parser.parse_args()
    os.environ['TURKCORD_RELAY_MODE'] = 'disabled'
    report = {'scope': 'Three real packaged processes on one Windows PC with disposable profiles, generated canvas video, fake audio devices and public relays disabled. No personal screen or camera capture.', 'passed': []}
    try:
        run(options.exe.resolve(strict=True), report)
        report['result'] = 'pass'
    except Exception as error:
        report['result'] = 'failed'
        report['failure'] = str(error)
        raise
    finally:
        options.output.write_text(json.dumps(report, indent=2, ensure_ascii=False) + '\n', encoding='utf-8')
        print(json.dumps(report, indent=2, ensure_ascii=False))
