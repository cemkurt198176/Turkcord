import { msg } from './locale-format.mjs';
import { STROKE_TOOLS } from './whiteboard-protocol.mjs';
import { boardObjectBounds, boardObjectFrame } from './whiteboard-geometry.mjs';

export const brushes = Object.freeze({
  pencil: {
    label: msg('İnce kurşun kalem'),
    tool: 'pen',
    opacity: 0.8,
    icon: 'pencil',
    scale: 0.62,
    thinning: 0.4,
  },
  ink: { label: msg('Basınçlı mürekkep'), tool: 'pen', opacity: 1, icon: 'ink', scale: 1, thinning: 0.78 },
  round: {
    label: msg('Sert yuvarlak fırça'),
    tool: 'brush',
    opacity: 1,
    icon: 'round',
    scale: 1.55,
    thinning: 0.38,
  },
  flat: { label: msg('Düz uçlu fırça'), tool: 'brush', opacity: 0.95, icon: 'flat', scale: 1.8 },
  calligraphy: { label: msg('Kaligrafi ucu'), tool: 'brush', opacity: 1, icon: 'calligraphy', scale: 1.9 },
  marker: { label: msg('Fosforlu işaretleyici'), tool: 'highlighter', opacity: 0.35, icon: 'marker', scale: 2.8 },
  airbrush: {
    label: msg('Yumuşak yuvarlak hava fırçası'),
    tool: 'brush',
    opacity: 0.75,
    icon: 'airbrush',
    scale: 2.5,
  },
  spray: { label: msg('Sprey boya'), tool: 'brush', opacity: 0.9, icon: 'spray', scale: 2.6 },
  chalk: { label: msg('Dokulu tebeşir'), tool: 'brush', opacity: 0.9, icon: 'chalk', scale: 1.8 },
  brushpen: {
    label: msg('Esnek uçlu mürekkep'),
    tool: 'pen',
    opacity: 1,
    icon: 'brushpen',
    scale: 1.95,
    thinning: 0.92,
  },
  charcoal: { label: msg('Kömür kalem'), tool: 'brush', opacity: 0.84, icon: 'charcoal', scale: 2.1 },
  bristle: { label: msg('Kuru kıl fırça'), tool: 'brush', opacity: 0.92, icon: 'bristle', scale: 2 },
  wash: { label: msg('Sulu boya yıkama'), tool: 'brush', opacity: 0.52, icon: 'wash', scale: 3.1 },
});
export const defaultBrush = (type) => (type === 'pen' ? 'ink' : type === 'highlighter' ? 'marker' : 'round');
export const styleFor = (object) =>
  brushes[object.tip || object.preset] || brushes[defaultBrush(object.type)];
export const opacityFor = (object) => object.opacity ?? (object.type === 'highlighter' ? 0.35 : 1);

function outline(ctx, points, size, thinning, penPressure = false) {
  // Append pressure-scaled discs and their connecting strips. Extending the
  // path cannot change a join or re-estimate pressure at an earlier point.
  const radius = (p) => Math.max(0.32, size * (0.5 + thinning * ((penPressure ? p : 0.5) - 0.5)));
  for (let i = 0; i < points.length; i++) {
    const [x, y, p] = points[i],
      r = radius(p);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arc(x, y, r, 0, Math.PI * 2);
    if (!i) {
      ctx.fill();
      continue;
    }
    const [a, b, q] = points[i - 1],
      prev = radius(q),
      dx = x - a,
      dy = y - b,
      len = Math.hypot(dx, dy);
    if (!len) {
      ctx.fill();
      continue;
    }
    const nx = -dy / len,
      ny = dx / len;
    ctx.moveTo(a + nx * prev, b + ny * prev);
    ctx.lineTo(a - nx * prev, b - ny * prev);
    ctx.lineTo(x - nx * r, y - ny * r);
    ctx.lineTo(x + nx * r, y + ny * r);
    ctx.closePath();
    ctx.fill();
  }
}

function samples(points, step) {
  step = Math.max(step, 0.65);
  const out = [points[0]];
  let distanceToNext = step;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1],
      b = points[i],
      length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    // Bound a single extreme jump independently of the rest of the gesture.
    const stride = Math.max(step, length / 96);
    while (distanceToNext <= length && length > 0) {
      const t = distanceToNext / length;
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]);
      distanceToNext += stride;
    }
    distanceToNext -= length;
  }
  return out;
}

function randomFor(id) {
  let seed = 2166136261;
  for (const c of id) {
    seed = Math.imul(seed ^ c.charCodeAt(0), 16777619) >>> 0;
  }
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

function texture(ctx, points, size, id, kind, penPressure) {
  const random = randomFor(id),
    step = Math.max(0.6, size * (kind === 'spray' ? 0.22 : 0.18));
  const dabs = samples(points, step),
    density = kind === 'spray' ? 11 : kind === 'chalk' ? 7 : 3;
  if (kind !== 'spray') {
    ctx.globalAlpha = kind === 'chalk' ? 0.15 : 0.37;
    outline(ctx, points, Math.max(0.7, size * (kind === 'chalk' ? 0.58 : 0.62)), 0.5, penPressure);
  }
  for (const [x, y, pressure] of dabs)
    for (let i = 0; i < density; i++) {
      const angle = random() * Math.PI * 2,
        radius = Math.sqrt(random()) * size * (kind === 'spray' ? 0.9 : 0.48) * (0.55 + pressure * 0.75);
      const grain = Math.max(
        0.4,
        size *
          (kind === 'chalk'
            ? 0.035 + random() * 0.1
            : kind === 'spray'
              ? 0.02 + random() * 0.045
              : 0.025 + random() * 0.055)
      );
      ctx.globalAlpha = (kind === 'spray' ? 0.2 : kind === 'chalk' ? 0.26 : 0.3) + random() * 0.46;
      ctx.beginPath();
      ctx.ellipse(
        x + Math.cos(angle) * radius,
        y + Math.sin(angle) * radius,
        grain,
        grain * (kind === 'chalk' ? 0.6 : 1),
        angle,
        0,
        Math.PI * 2
      );
      ctx.fill();
    }
  ctx.globalAlpha = 1;
}

function chisel(ctx, points, size, kind, penPressure) {
  const angle = kind === 'calligraphy' ? -0.67 : kind === 'marker' ? -0.22 : 0.68;
  const minor = kind === 'marker' ? 0.32 : kind === 'calligraphy' ? 0.16 : 0.36;
  for (const [x, y, pressure] of samples(points, size * 0.1)) {
    const scale = kind === 'marker' && !penPressure ? 1 : 0.3 + pressure;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    const w = size * scale,
      h = Math.max(0.6, w * minor);
    ctx.fillRect(-w / 2, -h / 2, w, h);
    ctx.restore();
  }
}

function airbrush(ctx, points, size, color) {
  for (const [x, y, p] of samples(points, size * 0.17)) {
    const radius = Math.max(1, size * (0.5 + p * 0.38)),
      gradient = ctx.createRadialGradient(x, y, 0, x, y, radius);
    gradient.addColorStop(0, color + 'c0');
    gradient.addColorStop(0.38, color + '75');
    gradient.addColorStop(0.76, color + '20');
    gradient.addColorStop(1, color + '00');
    ctx.fillStyle = gradient;
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fill();
  }
}

function dryBrush(ctx, points, size, id, charcoal) {
  const count = charcoal ? 11 : 8;
  const path = samples(points, Math.max(1, size * 0.18));
  // Continuous separated bristles follow the same hand path on each peer.
  for (let i = 0; i < count; i++) {
    const random = randomFor(id + '/' + i);
    const offset = ((i + random()) / count - 0.5) * size;
    ctx.globalAlpha = charcoal ? 0.12 + random() * 0.35 : 0.48 + random() * 0.45;
    let prior;
    for (const [x, y, p] of path) {
      const spread = 0.25 + p,
        noise = charcoal ? (random() - 0.5) * size * 0.17 : 0;
      const tip = [x + offset * spread * 0.62 + noise, y - offset * spread * 0.78];
      ctx.lineWidth = Math.max(0.45, size * (charcoal ? 0.13 : 0.055) * spread);
      if (prior && (!charcoal || random() > 0.18)) {
        ctx.beginPath();
        ctx.moveTo(...prior);
        ctx.lineTo(...tip);
        ctx.stroke();
      } else {
        ctx.beginPath();
        ctx.arc(...tip, ctx.lineWidth / 2, 0, Math.PI * 2);
        ctx.fill();
      }
      prior = tip;
    }
  }
}
function wash(ctx, points, size, color) {
  for (const [x, y, p] of samples(points, size * 0.26)) {
    const r = Math.max(1, size * (0.18 + 0.6 * p));
    const bloom = ctx.createRadialGradient(x, y, 0, x, y, r);
    bloom.addColorStop(0, color + '15');
    bloom.addColorStop(0.76, color + '28');
    bloom.addColorStop(0.92, color + '38');
    bloom.addColorStop(1, color + '00');
    ctx.fillStyle = bloom;
    ctx.globalAlpha = 0.3 + 0.7 * p;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }
}
function paintStroke(ctx, object, points, size) {
  const style = styleFor(object),
    chosen = object.tip || object.preset || defaultBrush(object.type);
  size = Math.max(0.65, size * style.scale);
  if (['pencil', 'chalk', 'spray'].includes(chosen))
    texture(ctx, points, size, object.id, chosen, object.penPressure);
  else if (['flat', 'calligraphy', 'marker'].includes(chosen))
    chisel(ctx, points, size, chosen, object.penPressure);
  else if (chosen === 'charcoal' || chosen === 'bristle')
    dryBrush(ctx, points, size, object.id, chosen === 'charcoal');
  else if (chosen === 'wash') wash(ctx, points, size, object.color);
  else if (chosen === 'airbrush') airbrush(ctx, points, size, object.color);
  else outline(ctx, points, size, style.thinning, object.penPressure);
}

function textRows(ctx, text, width) {
  const lines = [];
  for (const paragraph of text.split('\n')) {
    let line = '';
    for (const word of paragraph.match(/\S+\s*|\s+/gu) || []) {
      if (line && ctx.measureText((line + word).trimEnd()).width > width) {
        lines.push(line.trimEnd());
        line = '';
      }
      if (ctx.measureText(word.trimEnd()).width <= width) {
        line += word;
        continue;
      }
      // Mirror the editor's overflow wrapping for a pasted URL or long word.
      for (const char of word) {
        if (line && ctx.measureText(line + char).width > width) {
          lines.push(line);
          line = '';
        }
        line += char;
      }
    }
    lines.push(line.trimEnd());
  }
  return lines;
}
function paintText(ctx, object, a, b, size) {
  const x = Math.min(a[0], b[0]),
    y = Math.min(a[1], b[1]);
  const width = Math.max(1, Math.abs(b[0] - a[0])),
    height = Math.max(1, Math.abs(b[1] - a[1]));
  let font = Math.max(4, size * 7),
    lines = [];
  for (let attempt = 0; attempt < 6; attempt++) {
    ctx.font = '600 ' + font + 'px "Segoe UI", sans-serif';
    lines = textRows(ctx, object.text, width);
    const required = lines.length * font * 1.17;
    if (required <= height || font <= 4) break;
    font = Math.max(4, Math.min(font * 0.93, height / (lines.length * 1.17)));
  }
  ctx.textBaseline = 'top';
  ctx.beginPath();
  ctx.rect(x, y, width, height);
  ctx.clip();
  for (let i = 0; i < lines.length; i++) ctx.fillText(lines[i], x, y + i * font * 1.17, width);
}

function rawPaint(ctx, object, width, height) {
  const size = object.width * Math.min(width, height),
    points = object.points.map(([x, y, p]) => [x * width, y * height, p]);
  ctx.save();
  ctx.fillStyle = object.color;
  ctx.strokeStyle = object.color;
  ctx.lineWidth = Math.max(0.8, size);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const [a, b] = points;
  if (STROKE_TOOLS.includes(object.type)) paintStroke(ctx, object, points, size);
  else if (b) {
    if (object.type === 'text') paintText(ctx, object, a, b, size);
    else {
      ctx.beginPath();
      if (object.type === 'rectangle') ctx.rect(a[0], a[1], b[0] - a[0], b[1] - a[1]);
      else if (object.type === 'ellipse')
        ctx.ellipse(
          (a[0] + b[0]) / 2,
          (a[1] + b[1]) / 2,
          Math.max(0.5, Math.abs(b[0] - a[0]) / 2),
          Math.max(0.5, Math.abs(b[1] - a[1]) / 2),
          0,
          0,
          Math.PI * 2
        );
      else {
        ctx.moveTo(a[0], a[1]);
        ctx.lineTo(b[0], b[1]);
        if (object.type === 'arrow') {
          const angle = Math.atan2(b[1] - a[1], b[0] - a[0]),
            head = Math.max(9, size * 4);
          ctx.moveTo(b[0] - Math.cos(angle - 0.55) * head, b[1] - Math.sin(angle - 0.55) * head);
          ctx.lineTo(b[0], b[1]);
          ctx.lineTo(b[0] - Math.cos(angle + 0.55) * head, b[1] - Math.sin(angle + 0.55) * head);
        }
      }
      ctx.stroke();
    }
  }
  ctx.restore();
}

function eraseMasks(ctx, object, width, height) {
  const frame = boardObjectFrame(object);
  for (const erasure of object.erasures || []) {
    const { rx, ry, points } = erasure;
    ctx.save();
    ctx.globalCompositeOperation = 'destination-out';
    ctx.globalAlpha = 1;
    ctx.translate(frame.x * width, frame.y * height);
    ctx.scale(frame.width * width * rx, frame.height * height * ry);
    ctx.strokeStyle = '#000';
    ctx.fillStyle = '#000';
    ctx.lineWidth = 2;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const [first] = points;
    ctx.beginPath();
    if (points.length === 1) {
      ctx.arc(first[0] / rx, first[1] / ry, 1, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.moveTo(first[0] / rx, first[1] / ry);
      for (const p of points.slice(1)) ctx.lineTo(p[0] / rx, p[1] / ry);
      ctx.stroke();
    }
    ctx.restore();
  }
}

// A gesture previews one cut through the already composited ink. The original
// cached pixels and per-object masks stay untouched until pointer release.
export function paintEraserPreview(ctx, path, diameter, width, height) {
  if (!path.length) return;
  const size = diameter * Math.min(width, height),
    [x, y] = path[0];
  ctx.save();
  ctx.globalCompositeOperation = 'destination-out';
  ctx.beginPath();
  ctx.lineWidth = size;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  if (path.length === 1) {
    ctx.arc(x * width, y * height, size / 2, 0, Math.PI * 2);
    ctx.fill();
  } else {
    ctx.moveTo(x * width, y * height);
    for (let i = 1; i < path.length; i++) ctx.lineTo(path[i][0] * width, path[i][1] * height);
    ctx.stroke();
  }
  ctx.restore();
}

// A reusable cropped raster layer isolates each object's opacity and erasures.
// Unlike destination-out on the shared display canvas, this cannot clear
// neighboring objects or previous layers. Bounds are finite even for 4K.
export function paintWhiteboardObject(ctx, object, width, height, scratch, previewOpacity = 1) {
  const alpha = opacityFor(object) * previewOpacity;
  if (alpha === 1 && !object.erasures?.length) {
    rawPaint(ctx, object, width, height);
    return;
  }
  const b = boardObjectBounds(object),
    size = object.width * Math.min(width, height);
  const pad = Math.ceil(Math.max(12, size * 5));
  const x = Math.max(0, Math.floor(b.x * width - pad)),
    y = Math.max(0, Math.floor(b.y * height - pad));
  const w = Math.min(width, Math.ceil(b.right * width + pad)) - x,
    h = Math.min(height, Math.ceil(b.bottom * height + pad)) - y;
  if (w <= 0 || h <= 0) return;
  if (scratch.width < w) scratch.width = w;
  if (scratch.height < h) scratch.height = h;
  const layer = scratch.getContext('2d');
  layer.clearRect(0, 0, w, h);
  layer.save();
  layer.beginPath();
  layer.rect(0, 0, w, h);
  layer.clip();
  layer.translate(-x, -y);
  rawPaint(layer, object, width, height);
  eraseMasks(layer, object, width, height);
  layer.restore();
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.drawImage(scratch, 0, 0, w, h, x, y, w, h);
  ctx.restore();
}
