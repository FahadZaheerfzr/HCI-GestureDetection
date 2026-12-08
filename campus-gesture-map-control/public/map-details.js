export function drawDetails(svg, campus, add, places, openPlace) {
  const anchors = new Map([...campus.buildings, ...campus.pois].map((place) => [place.id, place]));
  const streets = add(svg, 'g', { class: 'street-detail' });
  const closeups = add(svg, 'g', { class: 'close-detail' });

  function feature(parent, { id, name, description, context }, x, y, width, height) {
    places.set(id, { id, name, description, context });
    const target = add(parent, 'g', {
      class: 'place zoom-feature', 'data-id': id, transform: 'translate(' + x + ' ' + y + ')',
      role: 'button', tabindex: 0, 'aria-label': name + ', ' + context,
    });
    add(target, 'rect', { class: 'feature-hit', x: 0, y: 0, width, height, rx: 5 });
    target.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      openPlace(id);
    });
    return target;
  }

  function label(parent, text, x, y, className = 'feature-label') {
    add(parent, 'text', { x, y, class: className }, text);
  }

  function entrance(anchorId, side, id, name, description, context) {
    const building = anchors.get(anchorId);
    if (!building) return;
    const south = side === 'south';
    const x = south ? building.x + building.w / 2 : building.x + building.w;
    const y = south ? building.y + building.h : building.y + building.h / 2;
    const line = south ? 'v 14' : 'h 14';
    add(streets, 'path', { class: 'entrance-line', d: 'M ' + x + ' ' + y + ' ' + line });
    const target = feature(streets, { id, name, description, context }, south ? x - 65 : x + 14, south ? y + 14 : y - 11, 130, 23);
    add(target, 'circle', { class: 'detail-pin', cx: 11, cy: 11.5, r: 4 });
    label(target, name, 70, 12);
  }

  entrance('building-a-arts-humanities', 'south', 'building-a-south-door', 'Step-free entrance',
    'The step-free entrance is on the south side of Building A.', 'Arts & Humanities');
  entrance('building-d-psychology', 'east', 'psychology-east-door', 'Participant entrance',
    'Use the east entrance and wait in the participant lounge before your appointment.', 'Psychology');

  const library = anchors.get('central-library');
  if (library) {
    const scene = add(closeups, 'g', {
      transform: 'translate(' + library.x + ' ' + library.y + ')',
    });
    add(scene, 'rect', { class: 'illustration-floor', x: 3, y: 3, width: 205, height: 161, rx: 7 });
    label(scene, 'CENTRAL LIBRARY', 106, 19, 'illustration-title');

    const tables = feature(scene, {
      id: 'library-group-tables', name: 'Group tables', context: 'Central Library',
      description: 'The library has bookable group study rooms on level 1.',
    }, 10, 30, 94, 95);
    const readers = feature(scene, {
      id: 'library-seated-readers', name: 'Seated readers', context: 'Central Library',
      description: 'Level 2 is for regular study, and level 3 is the silent study floor.',
    }, 108, 30, 93, 95);

    for (const [area, tableClass] of [[tables, 'group-table'], [readers, 'reading-table']]) {
      for (const [x, y] of [[26, 24], [67, 24], [26, 59], [67, 59]]) {
        add(area, 'rect', { class: tableClass, x: x - 12, y: y - 7, width: 24, height: 14, rx: 3 });
        add(area, 'rect', { class: 'illustration-paper', x: x - 3, y: y - 4, width: 6, height: 7, rx: 1 });
        add(area, 'rect', { class: 'illustration-person', x: x - 6, y: y + 7, width: 12, height: 8, rx: 4 });
        add(area, 'circle', { class: 'illustration-head', cx: x, cy: y + 12, r: 3 });
      }
    }
    label(tables, 'Group tables', 47, 86);
    label(readers, 'Seated readers', 47, 86);

    const printer = feature(scene, {
      id: 'library-printer', name: 'Printer', context: 'Central Library',
      description: 'Printing and scanning are available on every floor.',
    }, 10, 131, 191, 26);
    add(printer, 'rect', { class: 'illustration-printer', x: 62, y: 9, width: 15, height: 10, rx: 2 });
    add(printer, 'rect', { class: 'illustration-paper', x: 65, y: 4, width: 9, height: 10, rx: 1 });
    label(printer, 'Printer', 107, 13);
  }

  const boathouse = anchors.get('boathouse');
  if (boathouse) {
    const hire = feature(closeups, {
      id: 'boathouse-kayak-hire', name: 'Kayak hire', context: 'Boathouse',
      description: 'You can hire kayaks or paddle boards by the hour.',
    }, boathouse.x + 14, boathouse.y + boathouse.h * 0.62, 132, 58);
    for (const x of [49, 79]) {
      add(hire, 'ellipse', { class: 'illustration-kayak', cx: x, cy: 22, rx: 5, ry: 13, transform: 'rotate(24 ' + x + ' 22)' });
      add(hire, 'circle', { class: 'illustration-printer', cx: x, cy: 22, r: 2.5 });
    }
    label(hire, 'Kayak hire', 66, 45);
  }

  const cafe = anchors.get('lakeside-cafe');
  if (cafe) {
    const terrace = feature(closeups, {
      id: 'lakeside-cafe-terrace', name: 'Café terrace', context: 'Lakeside Café',
      description: 'The café has a terrace over Lake Serenity.',
    }, cafe.x + 38, cafe.y - 27, 115, 59);
    for (const x of [30, 57, 84]) {
      add(terrace, 'circle', { class: 'group-table', cx: x, cy: 21, r: 8 });
      add(terrace, 'circle', { class: 'illustration-head', cx: x, cy: 32, r: 3 });
    }
    label(terrace, 'Café terrace', 57, 46);
  }
}
