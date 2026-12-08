// Draws the small hand pictures in the gesture legend (elements with data-hand="...").
// Each finger is drawn as a thick rounded line from its base to its tip.
const SKIN = '#f6cfb0', LINE = '#8a5a3c';
const BASE = { thumb: [16, 47], index: [20, 33], middle: [28, 31], ring: [36, 32], pinky: [43, 35] };
const UP = { thumb: [5, 32], index: [19, 8], middle: [28, 5], ring: [37, 8], pinky: [46, 16] };
const CURLED = { thumb: [28, 42], index: [21, 27], middle: [29, 25], ring: [37, 26], pinky: [44, 29] };

function finger(points) {
  const d = points.map((p, i) => `${i ? 'L' : 'M'}${p[0]} ${p[1]}`).join(' ');
  return `<path d="${d}" stroke="${LINE}" stroke-width="9" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`
       + `<path d="${d}" stroke="${SKIN}" stroke-width="6" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`;
}
function hand(fingers, x = 0, extra = '') {
  // fingers: { thumb: 'up' | 'curled' | [points], index: ..., ... }
  const draw = (name) => {
    const f = fingers[name] || 'curled';
    return finger(Array.isArray(f) ? f : [BASE[name], f === 'up' ? UP[name] : CURLED[name]]);
  };
  const behind = ['index', 'middle', 'ring', 'pinky'].map(draw).join('');
  const palm = `<rect x="15" y="29" width="33" height="31" rx="11" fill="${SKIN}" stroke="${LINE}" stroke-width="1.5"/>`;
  const curledOverPalm = ['index', 'middle', 'ring', 'pinky'].filter((n) => (fingers[n] || 'curled') === 'curled')
    .map((n) => `<path d="M${BASE[n][0] - 3} ${BASE[n][1] + 2} q3 -4 6 0" stroke="${LINE}" stroke-width="1.2" fill="none"/>`).join('');
  return `<g transform="translate(${x} 0)">${behind}${palm}${curledOverPalm}${draw('thumb')}${extra}</g>`;
}
const arrow = (d) => `<path d="${d}" stroke="#1f78d1" stroke-width="2.5" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`;
const upDown = (x) => arrow(`M${x} 6 v54 M${x - 5} 12 l5 -6 l5 6 M${x - 5} 54 l5 6 l5 -6`);
const fourWay = arrow('M58 33 h22 M69 22 v22 M62 29 l-4 4 l4 4 M76 29 l4 4 l-4 4 M65 26 l4 -4 l4 4 M65 40 l4 4 l4 -4');

const OPEN = { thumb: 'up', index: 'up', middle: 'up', ring: 'up', pinky: 'up' };
const PICTURES = {
  point: [hand({ index: 'up' }), 60],
  pinch: [hand({ index: [BASE.index, [17, 10], [8, 13]], thumb: [BASE.thumb, [5, 31], [7, 17]] }) + '<circle cx="7.5" cy="15" r="5" fill="none" stroke="#e0245e" stroke-width="1.5"/>', 60],
  fist: [hand({}) + fourWay, 84],
  lshape: [hand({ index: 'up', thumb: [BASE.thumb, [1, 47]] }) + upDown(60), 68],
  victory: [hand({ index: [BASE.index, [14, 7]], middle: [BASE.middle, [31, 5]] }), 60],
  palm: [hand(OPEN), 60],
  bothhands: [hand(OPEN) + `<g transform="translate(110 0) scale(-1 1)">${hand(OPEN)}</g>`, 110],
};

for (const el of document.querySelectorAll('[data-hand]')) {
  const [svg, width] = PICTURES[el.dataset.hand];
  el.innerHTML = `<svg viewBox="-4 0 ${width + 4} 66" height="44" aria-hidden="true">${svg}</svg>`;
}
