"""Exercise distinct installed Turkcord processes over the normal renderer IPC and journal."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager, ExitStack
import hashlib
import importlib.util
import json
import math
import os
from pathlib import Path
import secrets
import statistics
import tempfile
import time
import uuid

import psutil

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
spec = importlib.util.spec_from_file_location('local_login', HERE / 'Test-LocalLogin.py')
qa = importlib.util.module_from_spec(spec)
spec.loader.exec_module(qa)


def eventually(probe, description, timeout=35):
    start = time.monotonic()
    while time.monotonic() - start < timeout:
        value = probe()
        if value:
            return value
        time.sleep(0.06)
    raise AssertionError('Timed out waiting for ' + description)


def invoke(w, method, *args):
    return w.js('desktop.peer.run(...' + json.dumps([method, *args]) + ')')


def journal(w, method, *args):
    return w.js('desktop.history.run(...' + json.dumps([method, *args]) + ')')


def contact(peer, remote):
    return next((row for row in invoke(peer, 'status')['contacts'] if row['id'] == remote), None)


def measure(w):
    result = {}
    root = psutil.Process(w.process_id)
    for process in [root, *root.children(recursive=True)]:
        try:
            with process.oneshot():
                times = process.cpu_times()
                result[process.pid] = [times.user + times.system, process.memory_info().rss]
        except psutil.NoSuchProcess:
            continue
    return result


@contextmanager
def opened(exe, directory, user, password, new=True):
    flags = ['--background-test-window', '--use-fake-device-for-media-stream',
             '--use-fake-ui-for-media-stream']
    with qa.launch(exe, directory, flags) as w:
        denied = w.js("desktop.peer.run('status').then(()=>false,()=>true)")
        assert denied, 'network state accessible from locked login origin'
        w.form(user, password, user if new else None)
        w.workspace(user)
        state = eventually(lambda: invoke(w, 'status')['transport'] == 'ready', 'unlocked networking endpoint')
        assert state
        yield w


def befriend(a, b):
    a_id = invoke(a, 'status')['id']
    b_status = invoke(b, 'status')
    invoke(a, 'request', b_status['code'])
    eventually(lambda: (contact(b, a_id) or {}).get('state') == 'incoming', 'inbound friend request')
    invoke(b, 'accept', a_id)
    for w, remote in [(a, b_status['id']), (b, a_id)]:
        eventually(lambda: (contact(w, remote) or {}).get('state') == 'friend', 'bilateral acceptance')
    a_scope = contact(a, b_status['id'])['scope']
    assert a_scope == contact(b, a_id)['scope']
    return a_scope


def send(w, scope, text):
    return journal(w, 'write', scope, 'create', None, {'text': text})


def has(w, scope, mid):
    return journal(w, 'message', scope, mid)


def run(exe, report):
    password = secrets.token_urlsafe(27)
    with tempfile.TemporaryDirectory(prefix='turkcord-multi-peer-') as tmp, ExitStack() as stack:
        p = Path(tmp)
        a_ctx = ExitStack()
        stack.callback(a_ctx.close)
        a = a_ctx.enter_context(opened(exe, p/'alpha', 'peer.alpha', password))
        b_ctx = ExitStack()
        stack.callback(b_ctx.close)
        b = b_ctx.enter_context(opened(exe, p/'bravo', 'peer.bravo', password))
        c = stack.enter_context(opened(exe, p/'charlie', 'peer.charlie', password))
        states = [invoke(w, 'status') for w in [a, b, c]]
        assert len({state['id'] for state in states}) == 3
        assert all(not state['contacts'] for state in states)
        report['passed'].append('Three processes with independent empty profiles and distinct endpoint IDs')
        start = time.monotonic()
        ab = befriend(a, b)
        bc = befriend(b, c)
        report['pairings'] = {'attempts': 2, 'successful': 2, 'totalSeconds': round(time.monotonic()-start, 3)}
        report['passed'].append('Two independent mutual friend approvals through public renderer bridge')
        name = 'private pair ' + secrets.token_hex(5)
        msg = send(a, ab, name)
        assert eventually(lambda: has(b, ab, msg), 'private DM')['text'] == name
        assert ab not in journal(c, 'scopes')
        report['passed'].append('DM replicated only to addressed peer')
        befriend(a, c)
        channel = {'source': str(uuid.uuid4()), 'channel': 'lobby', 'type': 'text', 'title': 'QA group',
                   'name': 'Lobby', 'members': [[s['id'], 63] for s in states]}
        invoke(a, 'publishRoom', channel)
        def room(w):
            return next((r for r in invoke(w, 'rooms') if r['source'] == channel['source']), None)
        for w in (b,c):
            offer = eventually(lambda: room(w), 'signed channel invitation')
            assert not offer['accepted']
            invoke(w, 'joinRoom', offer['id'])
        group = room(b)['scope']
        assert group == room(c)['scope']
        report['passed'].append('Signed channel membership propagated and separately accepted by peers')
        a_ctx.close()
        collective = send(b, group, 'owner is offline')
        assert eventually(lambda: has(c, group, collective), 'room chat after owner shutdown')['text'] == 'owner is offline'
        report['passed'].append('Authorized members continue channel conversation after owner process exits')
        times = []
        before = [measure(w) for w in [b, c]]
        begin = time.monotonic()
        for i in range(10):
            start = time.monotonic()
            body = f'Delivery sample {i}'
            mid = send(b, bc, body)
            assert eventually(lambda: has(c, bc, mid), 'automatic delivery')['text'] == body
            times.append(round(1000*(time.monotonic()-start), 1))
        after = [measure(w) for w in [b, c]]
        elapsed = time.monotonic() - begin
        report['delivery'] = {
            'observer': 'Sender journal write to recipient projection, sampled via local CDP every ~60 ms',
            'n': len(times), 'milliseconds': times, 'p50Ms': statistics.median(times),
            'p95Ms': sorted(times)[math.ceil(len(times)*.95)-1]
        }
        report['resources'] = {
            'windowSeconds': round(elapsed, 2),
            'measure': 'Electron process trees including native children. Working sets may share pages. CPU percent of one logical core. Sample includes CDP polling and local UI.',
            'peers': [{
                'workingSetMiB': round(sum(v[1] for v in last.values())/2**20, 1),
                'cpuPercentOfOneCore': round(sum(max(v[0]-first[k][0], 0) for k,v in last.items() if k in first)/elapsed*100, 1),
                'processesAtEnd': len(last)
            } for first, last in zip(before, after)]
        }
        # Use a second measurement window with a duration long enough to compare steady idle duty cycle.
        time.sleep(2)
        idle_start = time.monotonic()
        idle_before = [measure(w) for w in [b, c]]
        time.sleep(8)
        idle_after = [measure(w) for w in [b, c]]
        idle_elapsed = time.monotonic() - idle_start
        report['resources']['idle'] = {
            'windowSeconds': round(idle_elapsed, 2),
            'peers': [{'cpuPercentOfOneCore':round(100*sum(max(0,last[k][0]-first[k][0])
                       for k in first.keys() & last.keys())/idle_elapsed, 2),
                       'workingSetMiB':round(sum(v[1] for v in last.values())/2**20, 1)}
                      for first,last in zip(idle_before,idle_after)]}
        report['passed'].append('Ten DMs delivered automatically after the first peer exited')
        with ThreadPoolExecutor(2) as pool:
            writes = [pool.submit(send, w, bc, text) for w, text in [(b,'concurrent B'),(c,'concurrent C')]]
            ids = [task.result() for task in writes]
        eventually(lambda: all(has(w, bc, mid) for w in [b,c] for mid in ids), 'concurrent messages')
        count = len(journal(b, 'project', bc))
        invoke(b,'sync')
        invoke(c,'sync')
        assert len(journal(c, 'project', bc)) == count == 12
        report['passed'].append('Concurrent writes converge and repeated synchronization retains one copy per event')
        b_ctx.close()
        offline = send(c, bc, 'offline catch-up')
        start = time.monotonic()
        b = b_ctx.enter_context(opened(exe, p/'bravo', 'peer.bravo', password, new=False))
        unlocked = time.monotonic()
        assert invoke(b, 'status')['id'] == states[1]['id']
        assert eventually(lambda: has(b, bc, offline), 'restart catch-up')['text'] == 'offline catch-up'
        report['restartCatchUp'] = {
            'fromLaunchMs': round(1000*(time.monotonic()-start)),
            'fromUnlockedCodeMs': round(1000*(time.monotonic()-unlocked))}
        assert len(journal(b,'project',bc)) == 13
        report['passed'].append('Identity and logs survive process shutdown and missed DM catches up')
        invoke(b, 'block', states[2]['id'])
        assert (contact(b, states[2]['id']) or {}).get('state') == 'blocked'
        try:
            after_block = send(c, bc, 'after block')
        except RuntimeError:
            after_block = None
        if after_block:
            invoke(c, 'sync')
            time.sleep(2)
            assert not has(b, bc, after_block)
        report['passed'].append('Blocked peer cannot append new messages to receiver history through sync')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--exe', type=Path, default=qa.DEFAULT_EXE)
    parser.add_argument('--output', type=Path, default=Path(tempfile.gettempdir())/'turkcord-embedded-peers.json')
    args = parser.parse_args()
    os.environ['TURKCORD_RELAY_MODE'] = 'disabled'
    report = {
        'scope': 'Independent Turkcord Windows processes on a single physical host',
        'relayModeRequested': 'disabled',
        'passed': [],
        'notMeasured': ['separate physical computers and internet uplinks', 'CGNAT and restrictive firewalls',
                        'relay-only internet sessions', 'wire bandwidth and latency of actual speech']
    }
    try:
        run(args.exe.resolve(), report)
        report['result'] = 'pass'
    except Exception as error:
        report['result'] = 'failed'
        report['failure'] = str(error)
        raise
    finally:
        report['packageExeSha256'] = hashlib.sha256(args.exe.read_bytes()).hexdigest()
        appdir = args.exe.parent/'resources'/'app'
        fingerprint = hashlib.sha256()
        for f in sorted(appdir.rglob('*')):
            if f.is_file():
                fingerprint.update(f.relative_to(appdir).as_posix().encode() + b'\x00')
                fingerprint.update(hashlib.sha256(f.read_bytes()).digest())
        report['packageResourcesSha256'] = fingerprint.hexdigest()
        args.output.parent.mkdir(exist_ok=True, parents=True)
        args.output.write_text(json.dumps(report, indent=2)+'\n', encoding='utf-8')
        print(json.dumps(report, indent=2))
