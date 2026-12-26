import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { SELF_BOARD, WhiteboardSync } from '../app/whiteboard-sync.mjs';
import {
  BRUSH_TIPS,
  BRUSH_PRESETS,
  boardBytes,
  applyBoardEdit,
  cleanBoardObject,
  cleanBoardErasure,
  validBoardSignal,
  MAX_BOARD_BYTES,
  MAX_BOARD_OBJECTS,
  MAX_STROKE_POINTS,
  MAX_ERASURE_POINTS,
} from '../app/whiteboard-protocol.mjs';
import { areaErasureEdits, boardObjectFrame, maskBoardPoint } from '../app/whiteboard-geometry.mjs';
import { brushes, opacityFor } from '../app/whiteboard-paint.mjs';

function stroke(
  type = 'pen',
  points = [
    [0.1, 0.2, 0.3],
    [0.4, 0.6, 0.7],
  ]
) {
  return {
    id: randomUUID(),
    type,
    color: '#d14a4e',
    width: 0.005,
    points,
    ...(type === 'text' ? { text: 'Ortak tahta' } : {}),
  };
}
function network() {
  const clients = new Map(),
    edges = new Map(),
    traffic = [];
  let now = 1000;
  function add(name) {
    edges.set(name, new Set());
    const board = new WhiteboardSync({
      now: () => now,
      uuid: randomUUID,
      peers: () => [...edges.get(name)],
      send: (to, packet) => traffic.push({ from: name, to, packet }),
    });
    board.sessionChanged('call');
    clients.set(name, board);
    return board;
  }
  function connect(a, b) {
    edges.get(a).add(b);
    edges.get(b).add(a);
    clients.get(a).observe(b, clients.get(b).announcement());
    clients.get(b).observe(a, clients.get(a).announcement());
  }
  async function flush(filter = () => true) {
    for (let i = 0; i < 200; i++) {
      await Promise.resolve();
      await Promise.resolve();
      const pending = traffic.splice(0);
      if (!pending.length) {
        if (i > 8) break;
        continue;
      }
      for (const value of pending)
        if (filter(value)) clients.get(value.to).receive(value.from, value.packet, true);
    }
  }
  async function tick() {
    now += 2000;
    for (const board of clients.values()) board.tick();
    await flush();
  }
  return { add, connect, flush, tick, traffic };
}

test('three call participants draw concurrently, edit each other, and erase on owner shutdown', async () => {
  const net = network(),
    host = net.add('host'),
    left = net.add('left'),
    right = net.add('right');
  net.connect('host', 'left');
  net.connect('host', 'right');
  net.connect('left', 'right');
  host.screenChanged({ id: 'share' });
  assert.equal(host.enable(true), true);
  await net.flush();
  assert.equal(left.state('host').ready, true);
  assert.equal(right.state('host').ready, true);
  const a = stroke(),
    b = stroke('text'),
    c = stroke('rectangle');
  assert.ok(host.submit(SELF_BOARD, { action: 'put', object: a }));
  assert.ok(left.submit('host', { action: 'put', object: b }));
  assert.ok(right.submit('host', { action: 'put', object: c }));
  await net.flush();
  assert.equal(host.state(SELF_BOARD).revision, 3);
  assert.deepEqual(left.state('host').objects, host.state(SELF_BOARD).objects);
  assert.deepEqual(right.state('host').objects, host.state(SELF_BOARD).objects);
  assert.ok(right.submit('host', { action: 'put', object: { ...b, text: 'Değiştirildi' } }));
  assert.ok(left.submit('host', { action: 'delete', id: c.id }));
  await net.flush();
  assert.equal(host.state(SELF_BOARD).revision, 5);
  assert.equal(left.state('host').objects.find((o) => o.id === b.id).text, 'Değiştirildi');
  assert.ok(!right.state('host').objects.some((o) => o.id === c.id));
  const past = {
    type: 'commit',
    serial: host.state(SELF_BOARD).serial,
    epoch: host.state(SELF_BOARD).epoch,
    revision: 6,
    op: randomUUID(),
    edit: { action: 'put', object: c },
    before: null,
  };
  host.enable(false);
  await net.flush();
  assert.equal(left.state('host'), null);
  assert.equal(right.state('host'), null);
  left.receive('host', past);
  assert.equal(left.state('host'), null);
  host.enable(true);
  await net.flush();
  left.receive('host', past);
  assert.deepEqual(left.state('host').objects, []);
  assert.deepEqual(host.state(SELF_BOARD).objects, []);
  host.screenChanged({ id: 'new share' });
  await net.flush();
  assert.equal(right.state('host'), null);
});

test('late join reconstructs a multi-part snapshot and a revision gap is repaired', async () => {
  const net = network(),
    host = net.add('host'),
    left = net.add('left');
  net.connect('host', 'left');
  host.screenChanged({ id: 'share' });
  host.enable(true);
  await net.flush();
  const points = Array.from({ length: MAX_STROKE_POINTS }, (_, i) => [
    i / MAX_STROKE_POINTS,
    0.4 + (i % 50) * 0.005,
    0.3,
  ]);
  // Tiny number of complex paths generates several intentionally bounded chunks.
  for (let i = 0; i < 24; i++) host.submit(SELF_BOARD, { action: 'put', object: stroke('brush', points) });
  await net.flush();
  const late = net.add('late');
  net.connect('host', 'late');
  await net.flush();
  assert.ok(late.state('host').ready);
  assert.equal(late.state('host').objects.length, 24);
  assert.deepEqual(late.state('host').objects, host.state(SELF_BOARD).objects);
  const original = stroke(),
    following = stroke('line');
  host.submit(SELF_BOARD, { action: 'put', object: original });
  host.submit(SELF_BOARD, { action: 'put', object: following });
  await net.flush(
    (value) =>
      !(
        value.to === 'left' &&
        value.packet.type === 'commit' &&
        value.packet.edit?.object?.id === original.id
      ) && !(value.from === 'left' && value.packet.type === 'request')
  );
  assert.ok(left.state('host').revision < host.state(SELF_BOARD).revision);
  // The newer commit itself is the authenticated high-water mark. Recovery
  // must not depend on getting another call heartbeat.
  await net.tick();
  assert.deepEqual(left.state('host').objects, host.state(SELF_BOARD).objects);
});

test('duplicate submissions and stale sessions do not affect a replacement board', async () => {
  const net = network(),
    host = net.add('host'),
    guest = net.add('guest');
  net.connect('host', 'guest');
  host.screenChanged({ id: 'share' });
  host.enable(true);
  await net.flush();
  const board = host.state(SELF_BOARD),
    packet = {
      type: 'submit',
      serial: board.serial,
      epoch: board.epoch,
      op: randomUUID(),
      edit: { action: 'put', object: stroke() },
    };
  host.receive('guest', packet);
  host.receive('guest', packet);
  await net.flush();
  assert.equal(host.state(SELF_BOARD).revision, 1);
  host.enable(false);
  host.enable(true);
  host.receive('guest', packet);
  await net.flush();
  assert.equal(host.state(SELF_BOARD).revision, 0);
  assert.equal(host.state(SELF_BOARD).objects.length, 0);
  host.sessionChanged('new call');
  assert.equal(host.state(SELF_BOARD), null);
  assert.equal(host.enable(true), false);
});

test('authorization and schema bounds reject malformed and oversized coordinates', () => {
  const object = stroke(),
    from = randomUUID(),
    to = randomUUID(),
    packet = {
      type: 'submit',
      serial: 1,
      epoch: randomUUID(),
      op: randomUUID(),
      edit: { action: 'put', object },
    };
  assert.ok(validBoardSignal({ kind: 'board', from, to, packet }));
  assert.equal(validBoardSignal({ kind: 'board', from: 'forged', to, packet }), false);
  assert.equal(cleanBoardObject({ ...object, points: [[Infinity, 0, 1]] }), null);
  assert.equal(
    cleanBoardObject({ ...object, points: Array(MAX_STROKE_POINTS + 1).fill([0.1, 0.2, 0.5]) }),
    null
  );
  assert.equal(cleanBoardObject({ ...object, type: 'text', text: 'a'.repeat(281) }), null);
  const malformed = {
    type: 'snapshot',
    serial: 1,
    epoch: randomUUID(),
    revision: 0,
    index: 0,
    count: 1,
    objects: Array(MAX_BOARD_OBJECTS + 1).fill(object),
  };
  assert.equal(validBoardSignal({ kind: 'board', from, to, packet: malformed }), false);
});

test('local undo and redo replicate without overwriting a concurrent collaborator edit', async () => {
  const net = network(),
    host = net.add('host'),
    left = net.add('left'),
    right = net.add('right');
  net.connect('host', 'left');
  net.connect('host', 'right');
  host.screenChanged({ id: 'share' });
  host.enable(true);
  await net.flush();
  const object = stroke('text');
  left.submit('host', { action: 'put', object });
  await net.flush();
  assert.ok(left.state('host').canUndo);
  assert.equal(right.state('host').objects.length, 1);
  assert.ok(left.history('host', 'undo'));
  await net.flush();
  assert.equal(host.state(SELF_BOARD).objects.length, 0);
  assert.ok(left.state('host').canRedo);
  assert.ok(left.history('host', 'redo'));
  await net.flush();
  assert.equal(right.state('host').objects[0].text, object.text);
  right.submit('host', { action: 'put', object: { ...object, text: 'Changed by another person' } });
  await net.flush();
  assert.equal(left.history('host', 'undo'), false);
  assert.equal(host.state(SELF_BOARD).objects[0].text, 'Changed by another person');
  host.enable(false);
  host.enable(true);
  await net.flush();
  assert.equal(right.state('host').canUndo, false);
});

test('all brush presets and explicit opacity survive canonical object validation', () => {
  assert.deepEqual(new Set(Object.keys(brushes)), new Set([...BRUSH_PRESETS, ...Object.keys(BRUSH_TIPS)]));
  for (const [preset, style] of Object.entries(brushes)) {
    const fallback = BRUSH_TIPS[preset];
    const object = {
      ...stroke(style.tool),
      preset: fallback || preset,
      ...(fallback ? { tip: preset } : {}),
      penPressure: true,
      opacity: 0.65,
    };
    const clean = cleanBoardObject(object);
    assert.deepEqual(clean, object);
    assert.equal(opacityFor(clean), 0.65);
  }
  assert.equal(cleanBoardObject({ ...stroke('brush'), preset: 'unknown' }), null);
  assert.equal(cleanBoardObject({ ...stroke('brush'), preset: 'chalk', tip: 'wash' }), null);
  assert.equal(cleanBoardObject({ ...stroke('brush'), opacity: 1.2 }), null);
  assert.equal(
    cleanBoardErasure({ rx: 0.06, ry: 0.06, points: Array(MAX_ERASURE_POINTS + 1).fill([0.5, 0.5]) }),
    null
  );
  assert.equal(cleanBoardErasure({ rx: NaN, ry: 0.06, points: [[0.5, 0.5]] }), null);
  assert.equal(cleanBoardErasure({ rx: 0.1, ry: 0.1, points: [[600, 0]] }), null);
});

test('area erasure keeps stroke, shape and text geometry, with masks moving and scaling locally', () => {
  const pressure = {
    ...stroke('brush', [
      [0.1, 0.1, 0.2],
      [0.4, 0.1, 0.85],
    ]),
    preset: 'flat',
    opacity: 0.65,
  };
  const shape = stroke('rectangle', [
    [0.1, 0.25, 0.5],
    [0.45, 0.42, 0.5],
  ]);
  const text = stroke('text', [
    [0.1, 0.55, 0.5],
    [0.46, 0.68, 0.5],
  ]);
  const other = stroke('line', [
    [0.8, 0.2, 0.5],
    [0.95, 0.8, 0.5],
  ]);
  const edits = areaErasureEdits(
    [pressure, shape, text, other],
    [
      [0.25, 0.04],
      [0.25, 0.75],
    ],
    0.04,
    640,
    360
  );
  assert.deepEqual(
    edits.map((e) => e.id),
    [pressure.id, shape.id, text.id]
  );
  const frame = boardObjectFrame(shape),
    mask = edits[1].mask;
  const point = maskBoardPoint(shape, mask.points[0]);
  assert.ok(Math.abs(point[0] - 0.25) < 0.0001);
  assert.ok(Math.abs(point[1] - 0.04) < 0.0001);
  const moved = {
    ...shape,
    points: shape.points.map(([x, y, p]) => [x + 0.12, y + 0.08, p]),
    erasures: [mask],
  };
  const shifted = maskBoardPoint(moved, mask.points[0]);
  assert.ok(Math.abs(shifted[0] - point[0] - 0.12) < 0.00001);
  assert.ok(Math.abs(shifted[1] - point[1] - 0.08) < 0.00001);
  const resized = {
    ...shape,
    points: [
      [0.1, 0.25, 0.5],
      [0.8, 0.59, 0.5],
    ],
    erasures: [mask],
  };
  const resizedPoint = maskBoardPoint(resized, mask.points[0]);
  assert.ok(Math.abs(resizedPoint[0] - (frame.x + (point[0] - frame.x) * 2)) < 0.00001);
  assert.ok(Math.abs(resizedPoint[1] - (frame.y + (point[1] - frame.y) * 2)) < 0.00001);
});

test('cross-author concurrent mask edits merge, synchronize on late join and undo independently', async () => {
  const net = network(),
    host = net.add('host'),
    left = net.add('left'),
    right = net.add('right');
  net.connect('host', 'left');
  net.connect('host', 'right');
  host.screenChanged({ id: 'share' });
  host.enable(true);
  await net.flush();
  const object = {
    ...stroke('brush', [
      [0.1, 0.32, 0.2],
      [0.7, 0.32, 0.85],
    ]),
    preset: 'flat',
    opacity: 0.65,
  };
  left.submit('host', { action: 'put', object });
  await net.flush();
  const original = host.state(SELF_BOARD).objects[0],
    leftErase = areaErasureEdits(
      [object],
      [
        [0.3, 0.28],
        [0.3, 0.37],
      ],
      0.04,
      640,
      360
    );
  const rightErase = areaErasureEdits(
    [object],
    [
      [0.5, 0.28],
      [0.5, 0.37],
    ],
    0.05,
    640,
    360
  );
  assert.ok(host.submitMany(SELF_BOARD, leftErase));
  assert.ok(right.submitMany('host', rightErase));
  await net.flush();
  const masked = host.state(SELF_BOARD).objects[0];
  assert.equal(masked.id, original.id);
  assert.deepEqual(masked.points, original.points);
  assert.equal(masked.preset, 'flat');
  assert.equal(masked.opacity, 0.65);
  assert.equal(masked.erasures.length, 2);
  assert.deepEqual(left.state('host').objects, right.state('host').objects);
  const late = net.add('late');
  net.connect('host', 'late');
  await net.flush();
  assert.deepEqual(late.state('host').objects, [masked]);
  assert.ok(right.history('host', 'undo'));
  await net.flush();
  assert.equal(left.state('host').objects[0].erasures.length, 1);
  assert.ok(right.history('host', 'redo'));
  await net.flush();
  assert.deepEqual(host.state(SELF_BOARD).objects, [masked]);
  assert.ok(host.submit(SELF_BOARD, { action: 'delete', id: object.id }));
  await net.flush();
  assert.equal(late.state('host').objects.length, 0);
});

test('segmented pen gestures synchronize and undo as a single gesture', async () => {
  const net = network(),
    host = net.add('host'),
    viewer = net.add('viewer');
  net.connect('host', 'viewer');
  host.screenChanged({});
  host.enable(true);
  await net.flush();
  const group = randomUUID();
  for (let i = 0; i < 3; i++)
    viewer.submitMany('host', [{ action: 'put', object: { ...stroke(), stroke: group } }], group);
  await net.flush();
  assert.deepEqual(
    host.state(SELF_BOARD).objects.map((o) => o.stroke),
    Array(3).fill(group)
  );
  assert.ok(viewer.history('host', 'undo'));
  await net.flush();
  assert.equal(host.state(SELF_BOARD).objects.length, 0);
  assert.ok(viewer.history('host', 'redo'));
  await net.flush();
  assert.equal(host.state(SELF_BOARD).objects.length, 3);
  host.setInkInVideo(true);
  await net.flush();
  assert.equal(viewer.state('host').inkInVideo, true);
  viewer.observe('host', { serial: host.serial, epoch: host.announcement().epoch, revision: 3 });
  assert.equal(viewer.state('host').inkInVideo, true);
  host.setInkInVideo(false);
  await net.flush();
  assert.equal(viewer.state('host').inkInVideo, false);
});

test('one eraser gesture updates each local view once and pending masks retain their identity', async () => {
  const net = network(),
    host = net.add('host'),
    viewer = net.add('viewer');
  net.connect('host', 'viewer');
  host.screenChanged({});
  host.enable(true);
  await net.flush();
  const shapes = Array.from({ length: 36 }, () => stroke('rectangle'));
  host.submitMany(
    SELF_BOARD,
    shapes.map((object) => ({ action: 'put', object }))
  );
  await net.flush();
  const masks = areaErasureEdits(
    shapes,
    [
      [0.2, 0.25],
      [0.3, 0.4],
    ],
    0.02,
    800,
    600
  );
  let hostChanges = 0,
    viewerChanges = 0;
  host.change = () => hostChanges++;
  viewer.change = () => viewerChanges++;
  assert.ok(viewer.submitMany('host', masks));
  assert.equal(viewerChanges, 1);
  const pending = viewer.state('host');
  assert.equal(pending.canUndo, false);
  assert.equal(pending.objects.filter((o) => o.erasures?.length === 1).length, shapes.length);
  assert.equal(viewer.state('host').objects[0], pending.objects[0]);
  await net.flush();
  assert.deepEqual(viewer.state('host').objects, host.state(SELF_BOARD).objects);
  hostChanges = 0;
  const more = areaErasureEdits(
    shapes,
    [
      [0.22, 0.25],
      [0.33, 0.4],
    ],
    0.02,
    800,
    600
  );
  assert.ok(host.submitMany(SELF_BOARD, more));
  assert.equal(hostChanges, 1);
  await net.flush();
  assert.ok(viewer.state('host').objects.every((o) => o.erasures.length === 2));
  assert.ok(host.history(SELF_BOARD, 'undo'));
  await net.flush();
  assert.deepEqual(viewer.state('host').objects, pending.objects);
});

test('board accounting counts UTF-8 bytes and rejects an over-budget edit without changing prior ink', () => {
  const objects = new Map();
  const size = () => Buffer.byteLength(JSON.stringify([...objects.values()]));
  assert.equal(boardBytes(objects.values()), size());
  const note = cleanBoardObject({ ...stroke('text'), text: 'Çizim 📐 "ı"\nYeni satır' });
  assert.ok(applyBoardEdit(objects, { action: 'put', object: note }));
  const points = Array.from({ length: MAX_STROKE_POINTS }, () => [0.1234, 0.5678, 0.9012]);
  let accepted = true;
  while (accepted && objects.size < MAX_BOARD_OBJECTS) {
    const object = cleanBoardObject(stroke('pen', points));
    accepted = applyBoardEdit(objects, { action: 'put', object });
  }
  assert.equal(accepted, false);
  assert.ok(objects.size < MAX_BOARD_OBJECTS && size() <= MAX_BOARD_BYTES);
  assert.equal(boardBytes(objects.values()), size());
  assert.equal(objects.get(note.id), note);
  assert.ok(applyBoardEdit(objects, { action: 'delete', id: note.id }));
  assert.equal(boardBytes(objects.values()), size());
});
