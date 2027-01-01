// Draws the built-in picture sets of 翻牌對對碰 into public/pairgame/themes/ (file names: 群組_名稱.svg; the same 群組
// looks alike). Only needed when these drawings change: real photos are simply dropped into a folder there.
//   node scripts/make-pair-art.mjs
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = resolve(dirname(fileURLToPath(import.meta.url)), '../public/pairgame/themes');
function save(id, info, pictures) {
  mkdirSync(join(OUT, id), { recursive: true });
  writeFileSync(join(OUT, id, 'theme.json'), JSON.stringify(info, null, 2) + '\n');
  for (const [name, svg] of Object.entries(pictures)) writeFileSync(join(OUT, id, `${name}.svg`), svg + '\n');
  console.log(id, Object.keys(pictures).length);
}

// ---- flags (300 × 200) -------------------------------------------------------------------------------------------
// Left out on purpose: pairs nobody can tell apart on a card (Chad/Romania, Monaco/Indonesia).
const flag = (...parts) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 200" width="300" height="200">${parts.join('')}</svg>`;
const rect = (x, y, w, h, fill) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}"/>`;
const circle = (cx, cy, r, fill) => `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${fill}"/>`;
function bands(vertical, colors, weights = colors.map(() => 1)) {
  const size = vertical ? 300 : 200;
  const total = weights.reduce((a, b) => a + b, 0);
  let at = 0;
  return colors.map((c, i) => {
    const d = (size * weights[i]) / total;
    const from = at;
    at += d;
    // each band runs on to the edge, so no hairline shows between two of them
    return vertical ? rect(from, 0, 300 - from, 200, c) : rect(0, from, 300, 200 - from, c);
  }).join('');
}
const V = (...c) => bands(true, c);
const H = (...c) => bands(false, c);
function star(cx, cy, r, fill, { n = 5, inner = 0.382, turn = -90, extra = '' } = {}) {
  const pts = Array.from({ length: n * 2 }, (_, i) => {
    const a = ((turn + (i * 180) / n) * Math.PI) / 180;
    const d = i % 2 ? r * inner : r;
    return `${(cx + d * Math.cos(a)).toFixed(1)},${(cy + d * Math.sin(a)).toFixed(1)}`;
  });
  return `<polygon points="${pts.join(' ')}" fill="${fill}" ${extra}/>`;
}
const cross = (x, w, color) => rect(x - w / 2, 0, w, 200, color) + rect(0, 100 - w / 2, 300, w, color);
const serrated = (n, base, tip) => {
  const h = 200 / n;
  let d = `M0 0H${base}`;
  for (let i = 0; i < n; i++) d += `L${tip} ${(h * (i + 0.5)).toFixed(1)}L${base} ${(h * (i + 1)).toFixed(1)}`;
  return `<path d="${d}H0Z" fill="#fff"/>`;
};
const unionJack = `<g transform="scale(2.5 3.3333)"><clipPath id="a"><path d="M0 0h60v30H0z"/></clipPath><clipPath id="t"><path d="M30 15h30v15zv15H30zH0V15zV0h30z"/></clipPath><g clip-path="url(#a)"><path d="M0 0l60 30M60 0L0 30" stroke="#fff" stroke-width="6"/><path d="M0 0l60 30M60 0L0 30" clip-path="url(#t)" stroke="#c8102e" stroke-width="4"/><path d="M30 0v30M0 15h60" stroke="#fff" stroke-width="10"/><path d="M30 0v30M0 15h60" stroke="#c8102e" stroke-width="6"/></g></g>`;
const seven = { n: 7, inner: 0.45 };
const nz = { extra: 'stroke="#fff" stroke-width="4" paint-order="stroke"' };

// maple leaf: the official 11-point outline, 4800 units high
const maple = '<path transform="translate(150 100) scale(.0416667)" fill="#d80621" d="m-90 2030 45-863a95 95 0 0 0-111-98l-859 151 116-320a65 65 0 0 0-20-73l-941-762 212-99a65 65 0 0 0 34-79l-186-572 542 115a65 65 0 0 0 73-38l105-247 423 454a65 65 0 0 0 111-57l-204-1052 327 189a65 65 0 0 0 91-27L0-2001l332 652a65 65 0 0 0 91 27l327-189-204 1052a65 65 0 0 0 111 57l423-454 105 247a65 65 0 0 0 73 38l542-115-186 572a65 65 0 0 0 34 79l212 99-941 762a65 65 0 0 0-20 73l116 320-859-151a95 95 0 0 0-111 98l45 863z"/>';
const usStars = Array.from({ length: 9 }, (_, row) => Array.from({ length: row % 2 ? 5 : 6 }, (_, i) => star(10 + (row % 2) * 10 + i * 20, 10.8 + row * 10.8, 5, '#fff')).join('')).join('');

save('flags', { name: '相似國旗', order: 3, fit: 'contain', easy: 2 }, {
  '綠白橙_愛爾蘭': flag(V('#169b62', '#fff', '#ff883e')),
  '綠白橙_象牙海岸': flag(V('#ff8200', '#fff', '#009a44')),
  '綠白橙_義大利': flag(V('#008c45', '#fff', '#cd212a')),
  '綠黃紅_馬利': flag(V('#14b53a', '#fcd116', '#ce1126')),
  '綠黃紅_幾內亞': flag(V('#ce1126', '#fcd116', '#14b53a')),
  '綠黃紅_塞內加爾': flag(V('#00853f', '#fdef42', '#e31b23'), star(150, 100, 30, '#00853f')),
  '北歐十字_丹麥': flag(rect(0, 0, 300, 200, '#c8102e'), cross(108, 29, '#fff')),
  '北歐十字_挪威': flag(rect(0, 0, 300, 200, '#ba0c2f'), cross(109, 50, '#fff'), cross(109, 25, '#00205b')),
  '北歐十字_冰島': flag(rect(0, 0, 300, 200, '#02529c'), cross(108, 46, '#fff'), cross(108, 23, '#dc1e35')),
  '北歐十字_瑞典': flag(rect(0, 0, 300, 200, '#006aa7'), cross(112, 40, '#fecc02')),
  '北歐十字_芬蘭': flag(rect(0, 0, 300, 200, '#fff'), cross(108, 52, '#002f6c')),
  '紅白_印尼': flag(H('#ce1126', '#fff')),
  '紅白_波蘭': flag(H('#fff', '#dc143c')),
  '紅白_奧地利': flag(H('#c8102e', '#fff', '#c8102e')),
  '紅白_拉脫維亞': flag(bands(false, ['#9d2235', '#fff', '#9d2235'], [2, 1, 2])),
  '紅白藍_荷蘭': flag(H('#ae1c28', '#fff', '#21468b')),
  '紅白藍_盧森堡': flag(H('#ef3340', '#fff', '#00a3e0')),
  '紅白藍_法國': flag(V('#002654', '#fff', '#ce1126')),
  '黃紅_羅馬尼亞': flag(V('#002b7f', '#fcd116', '#ce1126')),
  '黃紅_比利時': flag(V('#000', '#fdda24', '#ef3340')),
  '黃紅_德國': flag(H('#000', '#d00', '#ffce00')),
  '紅白綠_匈牙利': flag(H('#ce2939', '#fff', '#477050')),
  '紅白綠_保加利亞': flag(H('#fff', '#00966e', '#d62612')),
  '五條紋_泰國': flag(bands(false, ['#a51931', '#f4f5f8', '#2d2a4a', '#f4f5f8', '#a51931'], [1, 1, 2, 1, 1])),
  '五條紋_哥斯大黎加': flag(bands(false, ['#002b7f', '#fff', '#ce1126', '#fff', '#002b7f'], [1, 1, 2, 1, 1])),
  '圓形_日本': flag(rect(0, 0, 300, 200, '#fff'), circle(150, 100, 60, '#bc002d')),
  '圓形_孟加拉': flag(rect(0, 0, 300, 200, '#006a4e'), circle(135, 100, 62, '#f42a41')),
  '圓形_帛琉': flag(rect(0, 0, 300, 200, '#4aadd6'), circle(135, 100, 60, '#ffde00')),
  '鋸齒_卡達': flag(rect(0, 0, 300, 200, '#8a1538'), serrated(9, 82, 118)),
  '鋸齒_巴林': flag(rect(0, 0, 300, 200, '#da291c'), serrated(5, 75, 125)),
  '星月_土耳其': flag(rect(0, 0, 300, 200, '#e30a17'), circle(100, 100, 50, '#fff'), circle(112.5, 100, 40, '#e30a17'), star(164, 100, 25, '#fff', { turn: 180 })),
  '星月_突尼西亞': flag(rect(0, 0, 300, 200, '#e70013'), circle(150, 100, 50, '#fff'), circle(150, 100, 37.5, '#e70013'), circle(160, 100, 30, '#fff'), star(163, 100, 22, '#e70013', { turn: 180 })),
  '南十字星_澳洲': flag(rect(0, 0, 300, 200, '#012169'), unionJack, star(75, 150, 30, '#fff', seven), star(225, 167, 15, '#fff', seven), star(187, 87, 15, '#fff', seven), star(225, 33, 15, '#fff', seven), star(258, 74, 15, '#fff', seven), star(240, 108, 9, '#fff')),
  '南十字星_紐西蘭': flag(rect(0, 0, 300, 200, '#012169'), unionJack, star(225, 160, 17, '#c8102e', nz), star(190, 84, 15, '#c8102e', nz), star(225, 38, 15, '#c8102e', nz), star(257, 74, 13, '#c8102e', nz)),
  '三橫條_哥倫比亞': flag(bands(false, ['#fcd116', '#003893', '#ce1126'], [2, 1, 1])),
  '三橫條_立陶宛': flag(H('#fdb913', '#006a44', '#c1272d')),
  '三橫條_亞美尼亞': flag(H('#d90012', '#0033a0', '#f2a800')),
  // no look-alikes here (no underscore in the name): the easy ones, two of them in the last round
  '台灣': flag(rect(0, 0, 300, 200, '#fe0000'), rect(0, 0, 150, 100, '#000095'), star(75, 50, 37.5, '#fff', { n: 12, inner: 0.6 }), circle(75, 50, 21.3, '#000095'), circle(75, 50, 18.8, '#fff')),
  '加拿大': flag(rect(0, 0, 300, 200, '#fff'), rect(0, 0, 75, 200, '#d80621'), rect(225, 0, 75, 200, '#d80621'), maple),
  '瑞士': flag(rect(0, 0, 300, 200, '#da291c'), rect(130, 40, 40, 120, '#fff'), rect(90, 80, 120, 40, '#fff')),
  '牙買加': flag(rect(0, 0, 300, 200, '#000'), '<path d="M0 0h300L150 100zM0 200h300L150 100z" fill="#007749"/><path d="M0 0l300 200M300 0L0 200" stroke="#ffb81c" stroke-width="34"/>'),
  '越南': flag(rect(0, 0, 300, 200, '#da251d'), star(150, 100, 60, '#ff0')),
  '美國': flag(H(...Array.from({ length: 13 }, (_, i) => (i % 2 ? '#fff' : '#b31942'))), rect(0, 0, 120, 107.7, '#0a3161'), usStars),
});

// ---- everyday things (emoji: each phone draws its own) ---------------------------------------------------------------
const emoji = (e) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200" width="200" height="200"><text x="100" y="150" font-size="140" text-anchor="middle" font-family="'Apple Color Emoji','Segoe UI Emoji','Noto Color Emoji',sans-serif">${e}</text></svg>`;
save('daily', { name: '日常生活', order: 1, fit: 'contain' }, Object.fromEntries(Object.entries({
  '紅果子_蘋果': '🍎', '紅果子_番茄': '🍅', '紅果子_櫻桃': '🍒', '紅果子_草莓': '🍓',
  '飲料_珍珠奶茶': '🧋', '飲料_汽水': '🥤', '飲料_鋁箔包': '🧃',
  '車子_公車': '🚌', '車子_小巴': '🚐', '車子_救護車': '🚑',
  '時鐘_兩點': '🕑', '時鐘_三點': '🕒', '時鐘_四點': '🕓',
  '書本_紅書': '📕', '書本_綠書': '📗', '書本_藍書': '📘', '書本_橘書': '📙',
  '鎖頭_上鎖': '🔒', '鎖頭_開鎖': '🔓', '鎖頭_鑰匙鎖': '🔐',
  '熱食_拉麵': '🍜', '熱食_火鍋': '🍲', '熱食_咖哩飯': '🍛',
  '圖表_長條圖': '📊', '圖表_上升': '📈', '圖表_下降': '📉',
}).map(([k, e]) => [k, emoji(e)])));

// ---- faces: cartoon stand-ins until the real photos come -----------------------------------------------------------------
// One family shares hair, skin and shirt; its members differ in the eyes, the mouth or a small extra.
const HAIR = {
  short: (c) => `<path d="M48 92C44 46 72 30 100 30s56 16 52 62c-8-20-20-30-30-32-22 8-50 6-62 4-6 6-10 16-12 28z" fill="${c}"/>`,
  long: (c) => `<path d="M42 156C34 60 62 28 100 28s66 32 58 128h-22V86c-16-4-28-12-36-22-8 10-20 18-36 22v70z" fill="${c}"/>`,
  bun: (c) => `<circle cx="100" cy="26" r="18" fill="${c}"/><path d="M48 94C42 50 70 34 100 34s58 16 52 60c-8-22-26-34-52-34S56 72 48 94z" fill="${c}"/>`,
  curly: (c) => [[52, 74], [58, 52], [76, 38], [100, 32], [124, 38], [142, 52], [148, 74]].map(([x, y]) => `<circle cx="${x}" cy="${y}" r="17" fill="${c}"/>`).join(''),
  bob: (c) => `<path d="M42 130C36 56 62 30 100 30s64 26 58 100h-18c4-22 2-36-2-50H62c-4 14-6 28-2 50z" fill="${c}"/>`,
};
const EYES = {
  open: '<circle cx="82" cy="100" r="5.5" fill="#2b2230"/><circle cx="118" cy="100" r="5.5" fill="#2b2230"/>',
  smile: '<path d="M74 102q8-9 16 0M110 102q8-9 16 0" fill="none" stroke="#2b2230" stroke-width="4.5" stroke-linecap="round"/>',
  wink: '<circle cx="82" cy="100" r="5.5" fill="#2b2230"/><path d="M110 101h16" stroke="#2b2230" stroke-width="4.5" stroke-linecap="round"/>',
};
const MOUTH = {
  smile: '<path d="M84 126q16 15 32 0" fill="none" stroke="#a8433f" stroke-width="4.5" stroke-linecap="round"/>',
  open: '<path d="M84 124h32q-3 19-16 19t-16-19z" fill="#a8433f"/>',
  flat: '<path d="M88 130h24" stroke="#a8433f" stroke-width="4.5" stroke-linecap="round"/>',
};
const EXTRA = {
  none: '',
  glasses: '<g fill="none" stroke="#33405e" stroke-width="4"><circle cx="81" cy="100" r="15"/><circle cx="119" cy="100" r="15"/><path d="M96 99q4-4 8 0"/></g>',
  mole: '<circle cx="124" cy="118" r="3.4" fill="#5b3326"/>',
};
const face = ([hair, color, skin, shirt, bg], [eyes, mouth, extra]) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200" width="200" height="200">${rect(0, 0, 200, 200, bg)}<path d="M28 200c4-34 34-46 72-46s68 12 72 46z" fill="${shirt}"/><path d="M84 136h32v24q-16 14-32 0z" fill="${skin}"/><ellipse cx="100" cy="100" rx="46" ry="52" fill="${skin}"/>${HAIR[hair](color)}${EYES[eyes]}${EXTRA[extra]}${MOUTH[mouth]}</svg>`;
const FAMILIES = {
  '短髮': [['short', '#2d2430', '#f3c9a5', '#3f74b5', '#dbe9f6'], { 阿明: ['open', 'smile', 'none'], 阿銘: ['open', 'smile', 'glasses'], 阿民: ['smile', 'open', 'none'] }],
  '長髮': [['long', '#4a2c22', '#f7d3b5', '#c8553d', '#fbe6d4'], { 小美: ['open', 'smile', 'none'], 小梅: ['wink', 'smile', 'none'], 小玫: ['open', 'smile', 'mole'] }],
  '包頭': [['bun', '#3a3a42', '#eebd96', '#4e8d6b', '#e0f0e3'], { 雅婷: ['smile', 'smile', 'none'], 雅亭: ['smile', 'smile', 'glasses'], 雅庭: ['open', 'flat', 'none'] }],
  '捲髮': [['curly', '#6b3f22', '#d9a27a', '#e0a030', '#fdf0cc'], { 大偉: ['open', 'open', 'none'], 大瑋: ['open', 'flat', 'none'], 大緯: ['open', 'open', 'glasses'] }],
  '鮑伯頭': [['bob', '#1f2a44', '#f9dcc4', '#8a5aa8', '#ece2f5'], { 怡君: ['open', 'flat', 'none'], 宜君: ['open', 'flat', 'mole'], 怡均: ['wink', 'open', 'none'] }],
};
save('faces', { name: '人臉辨識', order: 2, fit: 'cover' }, Object.fromEntries(
  Object.entries(FAMILIES).flatMap(([family, [look, members]]) => Object.entries(members).map(([name, m]) => [`${family}_${name}`, face(look, m)])),
));
