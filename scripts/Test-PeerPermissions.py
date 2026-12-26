"""Validate ordinary role changes, read-only membership and revocation on the packaged backend."""
from contextlib import ExitStack
from pathlib import Path
import argparse
import hashlib
import importlib.util
import json
import os
import secrets
import tempfile
import time
import uuid

spec=importlib.util.spec_from_file_location('embedded',Path(__file__).with_name('Test-EmbeddedPeers.py'))
qa=importlib.util.module_from_spec(spec)
spec.loader.exec_module(qa)


def denied(action):
    try:
        action()
    except RuntimeError:
        return
    raise AssertionError('Expected operation to be denied')


def run(report):
    with tempfile.TemporaryDirectory(prefix='turkcord-room-policy-') as tmp, ExitStack() as stack:
        password=secrets.token_urlsafe(27)
        data=Path(tmp)
        def launch(label,new=True):
            group=stack.enter_context(ExitStack())
            return group,group.enter_context(qa.opened(qa.qa.DEFAULT_EXE,data/label,label,password,new))
        actx,a=launch('role.owner')
        bctx,b=launch('role.member')
        qa.befriend(a,b)
        owner,member=[qa.invoke(w,'status')['id'] for w in (a,b)]
        policy={'source':str(uuid.uuid4()),'type':'text','channel':'lobby','name':'Lobby','title':'QA Space','members':[[owner,63],[member,1]]}
        def grant():
            return next((r for r in qa.invoke(b,'rooms') if r['source']==policy['source']),None)
        qa.invoke(a,'publishRoom',policy)
        row=qa.eventually(grant,'signed invitation')
        scope=row['scope']
        denied(lambda:qa.send(b,scope,'pending invitation'))
        qa.invoke(b,'joinRoom',row['id'])
        mid=qa.send(b,scope,'before demotion')
        assert qa.eventually(lambda:qa.has(a,scope,mid),'member message approved')
        denied(lambda:qa.journal(b,'write',scope,'pin',mid,{'enabled':True}))
        report['passed'].append('Joining is required to send, and send permission does not imply pin permission')
        policy['members']=[[owner,63],[member,0]]
        qa.invoke(a,'publishRoom',policy)
        qa.eventually(lambda:grant().get('rev',0)>=2,'signed demotion')
        denied(lambda:qa.send(b,scope,'after loss of send rights'))
        assert qa.has(b,scope,mid)['text']=='before demotion'
        next_id=qa.send(a,scope,'read-only member still receives')
        assert qa.eventually(lambda:qa.has(b,scope,next_id),'read-only recipient')
        report['passed'].append('Updated policy preserves earlier local history, denies writes, and permits reads')
        _,c=launch('role.late')
        qa.befriend(a,c)
        qa.befriend(b,c)
        late=qa.invoke(c,'status')['id']
        policy['members']=[[owner,63],[member,0],[late,1]]
        qa.invoke(a,'publishRoom',policy)
        crow=qa.eventually(lambda:next((r for r in qa.invoke(c,'rooms') if r['scope']==scope),None),'invite after demotion')
        qa.invoke(c,'joinRoom',crow['id'])
        assert qa.eventually(lambda:qa.has(c,scope,mid),'pre-demotion history for newly authorized member')['text']=='before demotion'
        qa.eventually(lambda:grant().get('rev',0)>=3,'shared three-party revision')
        report['passed'].append('Newly enrolled member can synchronize owner-approved history from a previously demoted writer')
        bctx.close()
        policy['members']=[[owner,63],[late,1]]
        qa.invoke(a,'publishRoom',policy)
        qa.eventually(lambda:any(r['scope']==scope and r['rev']>=4 for r in qa.invoke(c,'rooms')),
                      'remaining member receives signed policy with owner online')
        actx.close()
        bctx,b=launch('role.member',False)
        qa.eventually(lambda:grant().get('rev',0)>=4 and not grant()['accepted'],'revocation via online member with owner offline')
        denied(lambda:qa.send(b,scope,'after removal'))
        report['passed'].append('Returning removed member receives signed revocation via remaining member with owner offline')


def archive_depth(report):
    """Late admission after a role change with the authority and original writer both offline."""
    with tempfile.TemporaryDirectory(prefix='turkcord-checkpoint-') as tmp, ExitStack() as stack:
        password=secrets.token_urlsafe(27)
        def launch(label,new=True):
            group=stack.enter_context(ExitStack())
            return group,group.enter_context(qa.opened(qa.qa.DEFAULT_EXE,Path(tmp)/label,label,password,new))
        actx,a=launch('depth.owner')
        bctx,b=launch('depth.writer')
        cctx,c=launch('depth.holder')
        _,d=launch('depth.newcomer')
        owner,writer,holder,reader=[qa.invoke(w,'status')['id'] for w in (a,b,c,d)]
        for left,right in [(a,b),(a,c),(a,d),(c,d),(b,c)]:
            qa.befriend(left,right)
        policy={'source':str(uuid.uuid4()),'type':'text','channel':'room','name':'Room','title':'QA checkpoint',
                'members':[[owner,63],[writer,1],[holder,1]]}
        def grant(w):
            return next((r for r in qa.invoke(w,'rooms') if r['source']==policy['source']),{})
        qa.invoke(a,'publishRoom',policy)
        for peer in (b,c):
            row=qa.eventually(lambda:grant(peer),'initial grant')
            qa.invoke(peer,'joinRoom',row['id'])
        scope=grant(a)['scope']
        def rows(w):
            return [(row['id'],row['text']) for row in qa.journal(w,'project',scope)]
        def batch(w,prefix,count):
            result=[]
            for first in range(0,count,16):
                texts=[f'{prefix} {i:03d}' for i in range(first,min(first+16,count))]
                ids=w.js("(([scope,texts])=>texts.map(text=>desktop.history.run('write',scope,'create',null,{text})))("
                         +json.dumps([scope,texts])+")")
                result.extend(zip(ids,texts))
            return result
        observed=batch(b,'approved',165)
        for peer in (a,c):
            qa.eventually(lambda:set(rows(peer))==set(observed),'entire 165-row prefix replicated before partition',90)
        report['passed'].append('Owner and retained member independently materialized every one of 165 signed events')
        actx.close();cctx.close()
        unseen=batch(b,'partition-only',3)
        assert set(rows(b))==set(observed+unseen)
        bctx.close()
        actx,a=launch('depth.owner',False)
        cctx,c=launch('depth.holder',False)
        policy['members']=[[owner,63],[writer,0],[holder,1],[reader,0]]
        qa.invoke(a,'publishRoom',policy)
        qa.eventually(lambda:grant(c).get('rev',0)>=2,'retained member receives current role policy')
        offer=qa.eventually(lambda:grant(d),'newcomer gets invite')
        assert not offer['accepted']
        try:
            assert rows(d)==[]
        except RuntimeError:
            pass  # Some builds deny even read access until the invitation is accepted.
        # Do not let the authority or the original writer supply a single materialized row.
        actx.close()
        start=time.monotonic()
        qa.invoke(d,'joinRoom',offer['id'])
        qa.eventually(lambda:set(rows(d))==set(observed),'new member obtains full 165-row prefix from retained member',100)
        details=rows(d)
        assert len(details)==len(observed)
        report.update(approvedEventCount=len(observed),newMemberReceivedCount=len(details),
                      prefixCatchupMs=round((time.monotonic()-start)*1000),
                      ownerAndOriginalWriterOffDuringCatchup=True)
        report['passed'].append('Newly admitted reader reconstructed all 165 IDs and payloads from retained peer after owner and original writer shutdown')
        # The writer rejoins carrying three real signed local writes unseen by the owner at demotion.
        _,b=launch('depth.writer',False)
        qa.eventually(lambda:grant(b).get('rev',0)>=2,'demoted writer catches up through room members',65)
        denied(lambda:qa.send(b,scope,'after demotion'))
        marker=qa.send(c,scope,'after stale writer reconnect')
        for w in [b,d]:
            qa.eventually(lambda:qa.has(w,scope,marker),'post-reconnect delivery to active member',45)
        for w in [b,c,d]:
            qa.invoke(w,'sync')
        time.sleep(3)
        stale_ids={event_id for event_id,_ in unseen}
        for w in [c,d]:
            materialized=rows(w)
            assert not ({event_id for event_id,_ in materialized}&stale_ids)
            assert len(materialized)==len(observed)+1
        report.update(rejectedPartitionOnlyRows=len(unseen))
        report['passed'].append('Three locally authored partition-only writes stayed absent from both receivers after writer rejoined and authorized traffic resumed')

if __name__=='__main__':
    os.environ['TURKCORD_RELAY_MODE']='disabled'
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--archive-depth',action='store_true',help='Test a 165-event approval checkpoint with an offline writer')
    args=parser.parse_args()
    task=archive_depth if args.archive_depth else run
    filename='peer-history-depth.json' if args.archive_depth else 'peer-permissions.json'
    report={'scope':'Isolated packaged Windows processes on one host','passed':[]}
    try:
        task(report);report['result']='pass'
    except Exception as error:
        report['result']='failed';report['failure']=str(error);raise
    finally:
        report['packagedRoomStoreSha256']=hashlib.sha256((qa.qa.DEFAULT_EXE.parent/'resources/app/peer-rooms.cjs').read_bytes()).hexdigest()
        (Path(tempfile.gettempdir())/filename).write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8')
        print(json.dumps(report,indent=2))
