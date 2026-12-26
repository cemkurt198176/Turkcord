// Small original line icons drawn for this whiteboard's compact toolbar.
const paths = {
  snapshot: 'M3 7h4l2-3h6l2 3h4v13H3z M16 13a4 4 0 1 1-8 0 4 4 0 1 1 8 0',
  grip: 'M8 5h1 M15 5h1 M8 12h1 M15 12h1 M8 19h1 M15 19h1',
  orientation: 'M3 4h12v5H3z M16 12h5v9h-5z M5 13q0 6 6 6 M8 16l3 3-3 3',
  brushpen: 'M4 20q2-9 8-12l5 4Q10 14 4 20z M13 7l4-4 4 4-4 4',
  bristle: 'M7 3h10v7H7z M7 10l-3 10 M10 10l-2 10 M13 10v10 M16 10l3 9',
  charcoal: 'M4 15l10-12 6 5-10 12-6 1z M6 14l6 5 M4 22h7',
  wash: 'M12 2S5 10 5 15a7 7 0 0 0 14 0c0-5-7-13-7-13z M8 15q0 4 4 4',
  view: 'M5 2.8v17l4.7-4.1 3.2 6.1 3-1.6-3.1-5.8 6.2-.8z',
  select: 'M12 3v18 M3 12h18 M9 6l3-3 3 3 M9 18l3 3 3-3 M6 9l-3 3 3 3 M18 9l3 3-3 3',
  pen: 'M4 20l5-1 12-12-5-5L4 14z M13 5l5 5 M4 14l5 5',
  brush: 'M14 4l4 4-8 9-4-4z M6 13c-3 0-4 3-3 7 3 1 7 0 7-3',
  highlighter: 'M8 5l11 11-3 3L5 8z M5 8l-1 5 7 7 5-1 M3 21h7',
  eraser: 'M4 14 14 3l7 7-10 11H7z M9 9l10 10 M12 21h9',
  'area-eraser': 'M12 4a8 8 0 1 0 8 8 8 8 0 0 0-8-8z M12 9v6 M9 12h6',
  text: 'M4 5h16 M12 5v15 M8 20h8',
  line: 'M4 20 20 4 M4 17v3h3 M17 4h3v3',
  arrow: 'M4 12h16 M14 6l6 6-6 6',
  rectangle: 'M4 5h16v14H4z',
  ellipse: 'M20 12a8 6 0 1 1-16 0 8 6 0 0 1 16 0z',
  undo: 'M9 5l-5 5 5 5 M4 10h10a5 5 0 0 1 0 10h-2',
  redo: 'M15 5l5 5-5 5 M20 10H10a5 5 0 0 0 0 10h2',
  trash: 'M5 7h14 M10 3h4 M7 7l1 14h8l1-14 M10 11v6 M14 11v6',
  collapse: 'M15 5l-7 7 7 7',
  close: 'M5.5 5.5l13 13m0-13-13 13',
  pencil: 'M4 19 18 5l2 2L6 21z M4 19l2 2',
  ink: 'M12 3 5 14l3 6h8l3-6z M12 3v10 M12 13a1.5 1.5 0 1 1-.01 0',
  round: 'M12 4a8 8 0 1 0 .01 0',
  flat: 'M4 15 15 4l5 5L9 20z M4 15l5 5',
  calligraphy: 'M5 18q3-11 9-12l5 4Q13 10 5 18 M5 18l2 2',
  marker: 'M5 7h14v10H5z M3 20h18',
  airbrush: 'M12 7a5 5 0 1 0 .01 0 M12 3a9 9 0 1 0 .01 0',
  spray:
    'M4 6h.01 M10 5h.01 M16 6h.01 M7 10h.01 M12 10h.01 M20 10h.01 M4 16h.01 M9 15h.01 M15 15h.01 M19 19h.01 M12 21h.01',
  chalk: 'M4 17l3-5 M8 20l3-7 M12 15l3-8 M16 18l4-9 M5 7h.01 M17 4h.01',
};
export function setWhiteboardIcon(element, name) {
  if (!name.startsWith('icon:')) {
    element.textContent = name;
    return;
  }
  const key = name.slice(5),
    ns = 'http://www.w3.org/2000/svg',
    doc = element.ownerDocument;
  const svg = doc.createElementNS(ns, 'svg'),
    path = doc.createElementNS(ns, 'path');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', key === 'round' ? 2.7 : 1.75);
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('wb-icon');
  path.setAttribute('d', paths[key] || paths.pen);
  svg.append(path);
  element.replaceChildren(svg);
}
