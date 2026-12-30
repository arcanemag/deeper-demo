import { VaultLoader } from './vault-loader.js?v=5';
import { Quality } from './quality.js?v=3';
// DEEPER — real-time 3D scene (three.js).
// A torch-lit tomb corridor made of repeating rooms, and an animated 3D explorer who really runs
// from room to room. play.html drives it through window.SCENE3D; if this file or WebGL fails to
// load, play.html silently keeps its 2D picture scene.
//
// Everything in the tomb is built in code (no model files): five room dressings that rotate as he
// goes deeper, dust in the torchlight, embers, a shadow-casting key light, and the two big
// moments — the collapse and the escape.
//
// Character: body, outfit and animations from Quaternius' Universal Base Characters, Modular Character
// Outfits and Universal Animation Library — all CC0 (licences in art/3d/explorer/), with our own hat and pack.
import * as THREE from 'three';
import { GLTFLoader } from './vendor/three/loaders/GLTFLoader.js';
import { mergeVertices, mergeGeometries } from './vendor/three/utils/BufferGeometryUtils.js';
import { bakeRetarget } from './retarget.js';
import { EffectComposer } from './vendor/three/postprocessing/EffectComposer.js';
import { RenderPass } from './vendor/three/postprocessing/RenderPass.js';
import { ShaderPass } from './vendor/three/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from './vendor/three/postprocessing/UnrealBloomPass.js';

const ROOM = 14;            // length of one room (world units); the explorer is ~2.2 tall
const HALF_W = 6.0;         // half-width of each hall, wall to wall
const KX = 3.6;             // half-width of the walkway: the props and the gameplay view sit inside it
const PLAT_H = .25;         // the raised platform on each side, from KX out to the wall
const COL_X = 4.4;          // the colonnade on the platforms
const DOOR = 2.1;           // half-width of the doorway opening
const HEIGHT = 6.2;
const STAND = 5.0;          // how far inside a room he stops
const SEGMENTS = 5;
const KITS = 5;             // room dressings
const HERO_SCALE = 1.28;    // the explorer model is 1.8 tall; the tomb is built for a 2.3 hero

// ---------- look ----------
// A warm, glowing, painterly tomb: everything in amber and gold, shadows a rich warm brown, the corridor ahead
// glowing golden, a warm rim light that backlights statues and props, generous bloom on flames and gold, and
// the frame falling away into a deep vignette. The grade runs on the linear HDR image before tone mapping:
// saturation up, shadows pulled toward umber, highlights toward gold.
const GradeShader = {
  uniforms: { tDiffuse: { value: null }, vig: { value: .62 }, aspect: { value: 1.6 }, texel: { value: new THREE.Vector2() } },
  vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
  fragmentShader: `uniform sampler2D tDiffuse; uniform float vig, aspect; varying vec2 vUv;
    uniform vec2 texel;
    const vec3 luma = vec3(.2126, .7152, .0722);
    vec3 resolveDetail(vec3 c) {
      // One texel of the current render target, including fractional AUTO scales.
      vec3 n = texture2D(tDiffuse, vUv + vec2(0., texel.y)).rgb;
      vec3 s = texture2D(tDiffuse, vUv - vec2(0., texel.y)).rgb;
      vec3 e = texture2D(tDiffuse, vUv + vec2(texel.x, 0.)).rgb;
      vec3 w = texture2D(tDiffuse, vUv - vec2(texel.x, 0.)).rgb;
      float y = dot(c, luma);
      vec2 delta = max(abs(vec2(dot(n,luma), dot(e,luma)) - y),
                       abs(vec2(dot(s,luma), dot(w,luma)) - y));
      // Stair steps cross both axes. Leave straight edges intact and restore
      // a little contrast in softer textures. Bound the change near HDR flames.
      float peak = max(delta.x, delta.y);
      float edge = smoothstep(.12, .5, peak / (y + peak + .035));
      float corner = min(delta.x, delta.y) / max(peak, .0001);
      vec3 change = (.25 * (n + s + e + w) - c) * mix(-.22, .64 * corner, edge);
      vec3 limit = .32 * c + .04;
      return max(c + clamp(change, -limit, limit), 0.);
    }
    void main(){
      vec4 t = texture2D(tDiffuse, vUv);
      vec3 c = resolveDetail(t.rgb);
      float l = dot(c, luma);
      // vibrance: muted colours gain the most saturation, already-strong ones little; yellow-orange is held back so the
      // reds, teals, blues and greens come forward instead of the whole frame turning gold
      { float mx = max(c.r, max(c.g, c.b)), mn = min(c.r, min(c.g, c.b)), sat = (mx - mn) / max(mx, 1e-4);
        float yel = smoothstep(.04, .0, abs(c.g / max(c.r, 1e-4) - .72)) * step(c.b, c.g);   // how close the hue is to amber
        c = max(mix(vec3(l), c, 1. + .5 * (1. - sat) * (1. - .7 * yel)), 0.); }                                       // rich colour, with the fire and gold as the accents
      c *= mix(vec3(1.0, .9, .84), vec3(1.0, .99, .95), smoothstep(.0, .6, l));     // warm shadows, near-neutral highlights: less yellow wash   // umber shadows, golden highlights
      c += vec3(.04, .028, .018);                                               // shadows lift to warm brown, never dead black
      vec2 d = (vUv - .5) * vec2(aspect, 1.); float r = length(d) / length(vec2(aspect, 1.) * .5);
      c *= mix(1., smoothstep(1.05, .32, r), vig);
      gl_FragColor = vec4(c, t.a);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }`,
};
let composer = null, bloom = null, grade = null;
const draw = () => composer ? composer.render() : renderer.render(scene, camera);

const canvas = document.getElementById('scene3d');
const frame = document.getElementById('frame');
let renderer, scene, camera, clock, mixer, hero, heroRoot, actions = {}, current = '';
let room = 0, heroZ = -STAND, camZ = 0, runTween = null, facing = Math.PI, facingT = Math.PI;
let simNow = 0, died = false, carry = null, carryW = 1, trickle = 2;
let torchObj = null, torchHome = null, torchFall = null, loot = null;
const LIE = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, .7, Math.PI / 2 - .06));   // a torch lying on the floor
const Q = new THREE.Quaternion();
let heat = 0, collapsed = false, cheering = false, eventT = 0, nextRumble = 6, stepT = 0;
let packModel = null;     // his rucksack: "Traveler's backpack Dnd" by efforya (art/3d/backpack/CREDITS.txt); ?pack=built for the one built to fit
let key, keyTarget, rim, winLight, farGlow, eyeMat, motes, embers, grit, mats, tex = {};
const coinPool = [], rubblePool = [];
const segs = [], rocks = [], coins = [], flames = [], glints = [], clouds = [], mists = [];
const cam = { x: 0, lx: 0, y: 3.1, z: 6.2, ly: 1.0, lz: -3.5, fov: 50 }, camT = { ...cam };
const CAM_HOME = { x: 0, lx: 0, y: 3.1, z: 6.2, ly: 1.0, lz: -3.5, fov: 50 };
const V = new THREE.Vector3(), C1 = new THREE.Color(), C2 = new THREE.Color();
const rnd = (a, b) => a + Math.random() * (b - a);

// ---------- procedural textures ----------
function stoneTexture(kind) {
  const c = document.createElement('canvas'); c.width = c.height = 512;
  const g = c.getContext('2d');
  g.fillStyle = kind === 'floor' ? '#1c150c' : '#22190e'; g.fillRect(0, 0, 512, 512);
  const rows = kind === 'floor' ? 6 : 5, bh = 512 / rows;
  for (let r = 0; r < rows; r++) {
    const cols = kind === 'floor' ? 4 : 3, bw = 512 / cols, off = (r % 2) * bw / 2;
    for (let i = -1; i <= cols; i++) {
      const x = i * bw + off, y = r * bh, v = rnd(-16, 16);
      const base = kind === 'floor' ? [96, 78, 54] : [124, 100, 66];
      g.fillStyle = `rgb(${base[0] + v},${base[1] + v},${base[2] + v * .7})`;
      g.fillRect(x + 4, y + 4, bw - 8, bh - 8);
      // worn edges + speckle
      const grd = g.createLinearGradient(x, y, x, y + bh);
      grd.addColorStop(0, 'rgba(255,230,180,.12)'); grd.addColorStop(1, 'rgba(0,0,0,.30)');
      g.fillStyle = grd; g.fillRect(x + 4, y + 4, bw - 8, bh - 8);
      for (let k = 0; k < 46; k++) { g.fillStyle = `rgba(0,0,0,${rnd(.04, .18)})`; g.fillRect(x + rnd(5, bw - 9), y + rnd(5, bh - 9), rnd(1, 5), rnd(1, 4)); }
      // a crack now and then
      if (Math.random() < .3) {
        g.strokeStyle = 'rgba(20,12,4,.6)'; g.lineWidth = 1.6; g.beginPath();
        let cx = x + rnd(10, bw - 10), cy = y + 5; g.moveTo(cx, cy);
        while (cy < y + bh - 8) { cx += rnd(-12, 12); cy += rnd(8, 18); g.lineTo(cx, cy); }
        g.stroke();
      }
      // carved glyphs on some wall blocks
      if (kind === 'wall' && Math.random() < .3) {
        g.strokeStyle = 'rgba(30,18,6,.7)'; g.lineWidth = 3; g.lineCap = 'round';
        g.save(); g.translate(x + bw / 2, y + bh / 2); g.scale(.5, .5); g.translate(-(x + bw / 2), -(y + bh / 2));
        for (let k = 0; k < 5; k++) {
          const gx = x + 20 + k * (bw - 40) / 5, gy = y + bh / 2;
          g.beginPath();
          const t = Math.floor(rnd(0, 4));
          if (t === 0) { g.arc(gx + 10, gy, 11, 0, Math.PI * 2); g.moveTo(gx + 10, gy + 11); g.lineTo(gx + 10, gy + 30); }
          else if (t === 1) { g.moveTo(gx, gy - 22); g.lineTo(gx + 20, gy - 22); g.lineTo(gx + 10, gy + 4); g.closePath(); g.moveTo(gx + 10, gy + 4); g.lineTo(gx + 10, gy + 28); }
          else if (t === 2) { g.moveTo(gx, gy - 20); g.lineTo(gx, gy + 26); g.moveTo(gx + 12, gy - 20); g.lineTo(gx + 12, gy + 26); g.moveTo(gx - 4, gy); g.lineTo(gx + 18, gy); }
          else { g.moveTo(gx, gy + 20); g.quadraticCurveTo(gx + 10, gy - 34, gx + 22, gy + 20); g.moveTo(gx + 4, gy + 6); g.lineTo(gx + 18, gy + 6); }
          g.stroke();
        }
        g.restore();
      }
    }
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  return t;
}
function radialTexture(stops, size = 128, cy = .5) {
  const c = document.createElement('canvas'); c.width = c.height = size; const g = c.getContext('2d');
  const r = g.createRadialGradient(size / 2, size * cy, 1, size / 2, size / 2, size / 2 - 2);
  for (const [o, col] of stops) r.addColorStop(o, col);
  g.fillStyle = r; g.fillRect(0, 0, size, size);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}
function glintTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 64; const g = c.getContext('2d');
  g.translate(32, 32);
  for (const [a, len] of [[0, 30], [Math.PI / 2, 30], [Math.PI / 4, 12], [-Math.PI / 4, 12]]) {
    g.save(); g.rotate(a);
    const gr = g.createLinearGradient(-len, 0, len, 0);
    gr.addColorStop(0, 'rgba(255,230,150,0)'); gr.addColorStop(.5, 'rgba(255,250,225,1)'); gr.addColorStop(1, 'rgba(255,230,150,0)');
    g.fillStyle = gr; g.fillRect(-len, -1.3, len * 2, 2.6); g.restore();
  }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}
function shaftTexture() {
  const c = document.createElement('canvas'); c.width = 8; c.height = 128; const g = c.getContext('2d');
  const r = g.createLinearGradient(0, 0, 0, 128);
  r.addColorStop(0, 'rgba(255,255,255,.9)'); r.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = r; g.fillRect(0, 0, 8, 128);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}

// ---------- painted tomb walls (our own design, drawn in code) ----------
// Laid out the way real painted tombs are: a dark dado at the foot, one tall register of striding
// figures, columns of picture-writing and big emblems on cream plaster, and a spear-top frieze above.
const PAL = { plaster: '#e8d4a6', red: '#c8402a', teal: '#1fa39a', blue: '#2c60c4', gold: '#f2b52e', ink: '#1e1a14', white: '#f6eed6', green: '#4f9a3e', skin: '#b8562e' };
function poly(g, pts, fill) { g.beginPath(); pts.forEach((p, i) => i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1])); g.closePath(); g.fillStyle = fill; g.fill(); }
function disc(g, x, y, r, fill) { g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fillStyle = fill; g.fill(); }
// Real hieroglyphs (Noto Sans Egyptian Hieroglyphs, art/fonts/, loaded by init before any texture is drawn):
// the common phonetic signs that fill real tomb texts, plus the great symbols — ankh, djed, was, the eye, scarab, sun.
const HIERO = { ok: false, font: 'DeeperHiero' };
const SIGNS = [0x13153, 0x1313F, 0x131CB, 0x13216, 0x132AA, 0x1308B, 0x133CF, 0x13191, 0x132F4, 0x1339B, 0x130C0, 0x13171, 0x13283, 0x1340D, 0x133A1, 0x13193, 0x1309D, 0x131CC, 0x1316D, 0x13250, 0x132B9, 0x1320E, 0x133BF,
  0x132F9, 0x132BD, 0x13300, 0x13080, 0x131A3, 0x131F3, 0x13184, 0x13143, 0x130ED, 0x13000, 0x13050, 0x1319B, 0x13079].map(c => String.fromCodePoint(c));
const SACRED = [0x132F9, 0x132BD, 0x13300].map(c => String.fromCodePoint(c));          // ankh, djed, was: life, stability, power
async function loadHieroglyphs() {
  try {
    const f = new FontFace(HIERO.font, 'url(art/fonts/NotoSansEgyptianHieroglyphs.woff2)');
    await Promise.race([f.load().then(ff => { document.fonts.add(ff); HIERO.ok = true; }), new Promise(r => setTimeout(r, 4000))]);
  } catch (e) { console.warn('hieroglyph font unavailable — drawn signs instead', e); }
}
// one sign set in the font, centred in a box of size s at (x, y)
function sign(g, ch, x, y, s, col) {
  g.save(); g.font = `${s * 1.08}px ${HIERO.font}`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = col; g.fillText(ch, x, y); g.restore();
}
// ---------- painted figures ----------
// The big figures of the wall paintings are the font's own signs, drawn large and then painted the way a
// tomb painter coloured an outline drawing: every area the ink line closes is filled with flat mineral
// colour chosen by where it sits on the body, then the line goes back on top.
const PAINT = { wig: '#1b2236', skin: '#c05a30', linen: '#f6eed6', gold: '#f2b52e', blue: '#2c60c4', green: '#4f9a3e', ink: '#1a140e' };
const FIGS = {
  king: [0x1301A, 0x1301B, 0x13019], bearer: [0x13059, 0x13017],
  god: [[0x13062, '#16130f'], [0x1305F, '#1b2236'], [0x13060, '#2f6f6a'], [0x13069, PAINT.blue], [0x1306C, PAINT.blue]],   // [sign, colour of the head]
};
// enthroned gods wear a white robe: ochre shows at the face and arms, the large areas of the body are linen
const godColour = (fy, small, head, fx, big) => small ? PAINT.gold : big ? PAINT.linen : fy < .2 ? head : PAINT.skin;
function bodyColour(fy, small, head) {
  if (small) return PAINT.gold;                       // collars, armlets, sceptre heads
  if (fy < .2) return head || PAINT.wig;
  if (fy < .5) return PAINT.skin;
  if (fy < .74) return PAINT.linen;
  return PAINT.skin;
}
// draws sign `cp` standing on `ground`, `h` tall, centred on x; dir 1 faces left (as the font draws it), -1 faces right
function paintedSign(g, cp, x, ground, h, dir = 1, head = null, colour = bodyColour) {
  const ch = String.fromCodePoint(cp), pad = 6, m0 = document.createElement('canvas').getContext('2d');
  m0.font = `100px ${HIERO.font}`; const m = m0.measureText(ch), k = h / (m.actualBoundingBoxAscent + m.actualBoundingBoxDescent);
  const W = Math.ceil((m.actualBoundingBoxLeft + m.actualBoundingBoxRight) * k) + pad * 2, H = Math.ceil(h) + pad * 2;
  const draw = (c, col) => { c.font = `${100 * k}px ${HIERO.font}`; c.fillStyle = col; c.textBaseline = 'alphabetic'; c.fillText(ch, pad + m.actualBoundingBoxLeft * k, pad + m.actualBoundingBoxAscent * k); };
  const line = document.createElement('canvas'); line.width = W; line.height = H; const lc = line.getContext('2d', { willReadFrequently: true });
  draw(lc, '#000'); const src = lc.getImageData(0, 0, W, H).data, N = W * H;
  // 0 = unvisited open pixel, 1 = ink, 2 = outside the figure, 3+ = an enclosed area
  const lab = new Int32Array(N); for (let i = 0; i < N; i++) if (src[i * 4 + 3] > 110) lab[i] = 1;
  const stack = new Int32Array(N), flood = (seed, v) => { let n = 0, sp = 0, minY = H, maxY = 0, sy = 0, sx = 0; stack[sp++] = seed; lab[seed] = v;
    while (sp) { const p = stack[--sp], px = p % W, py = (p / W) | 0; n++; sy += py; sx += px; if (py < minY) minY = py; if (py > maxY) maxY = py;
      if (px > 0 && !lab[p - 1]) { lab[p - 1] = v; stack[sp++] = p - 1; } if (px < W - 1 && !lab[p + 1]) { lab[p + 1] = v; stack[sp++] = p + 1; }
      if (py > 0 && !lab[p - W]) { lab[p - W] = v; stack[sp++] = p - W; } if (py < H - 1 && !lab[p + W]) { lab[p + W] = v; stack[sp++] = p + W; } }
    return { n, cy: sy / n, cx: sx / n }; };
  for (let px = 0; px < W; px++) for (const p of [px, N - W + px]) if (!lab[p]) flood(p, 2);
  for (let py = 0; py < H; py++) for (const p of [py * W, py * W + W - 1]) if (!lab[p]) flood(p, 2);
  const fill = document.createElement('canvas'); fill.width = W; fill.height = H; const fc = fill.getContext('2d'), img = fc.createImageData(W, H), d = img.data, cols = [];
  for (let i = 0, v = 3; i < N; i++) if (!lab[i]) { const r = flood(i, v); cols[v] = colour((r.cy - pad) / h, r.n < h * h * .0012, head, (r.cx - pad) / (W - pad * 2), r.n > h * h * .035); v++; }
  // a god's head is his colour from the neck up (jackal black, ibis and ram heads), even where the outline leaves a gap
  const neck = pad + h * .27;
  const rgb = {}; for (let i = 0; i < N; i++) { const v = lab[i]; if (v < 3) continue; const c = head && i < neck * W && cols[v] !== PAINT.gold ? head : cols[v], q = rgb[c] || (rgb[c] = [1, 3, 5].map(o => parseInt(c.slice(o, o + 2), 16)));
    d[i * 4] = q[0]; d[i * 4 + 1] = q[1]; d[i * 4 + 2] = q[2]; d[i * 4 + 3] = 255; }
  fc.putImageData(img, 0, 0);
  // At wall size the font's strokes are far heavier than a painter's line: thin the ink by `thin` px a side, and
  // spread the colour out under where the ink was so no plaster shows between them.
  const thin = Math.max(0, Math.round(h / 150));
  fc.globalCompositeOperation = 'destination-over'; for (let i = 0; i <= thin + 1; i++) for (const [ox, oy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) fc.drawImage(fill, ox, oy);
  const ink = document.createElement('canvas'); ink.width = W; ink.height = H; const ic = ink.getContext('2d'); draw(ic, PAINT.ink);
  if (thin) { const full = document.createElement('canvas'); full.width = W; full.height = H; full.getContext('2d').drawImage(ink, 0, 0);
    ic.globalCompositeOperation = 'destination-in'; for (const [ox, oy] of [[thin, 0], [-thin, 0], [0, thin], [0, -thin]]) ic.drawImage(full, ox, oy); }
  fc.globalCompositeOperation = 'source-over'; fc.drawImage(ink, 0, 0);
  g.save(); g.translate(x, ground + pad); g.scale(dir, 1); g.drawImage(fill, -W / 2, -H); g.restore();
  return W - pad * 2;
}
// an offering table between king and god: a stand heaped with loaves, a jar and a lotus
function offeringTable(g, x, ground, s) {
  poly(g, [[x - .1 * s, ground], [x + .1 * s, ground], [x + .06 * s, ground - .42 * s], [x - .06 * s, ground - .42 * s]], PAINT.gold);
  g.fillStyle = PAINT.ink; g.fillRect(x - .32 * s, ground - .46 * s, .64 * s, .05 * s);
  for (let i = 0; i < 5; i++) { const bx = x - .24 * s + i * .12 * s; g.fillStyle = i % 2 ? '#c98a3e' : '#b8692e'; g.beginPath(); g.ellipse(bx, ground - .53 * s, .06 * s, .08 * s, 0, 0, 7); g.fill(); }
  g.fillStyle = PAINT.green; g.beginPath(); g.moveTo(x, ground - .6 * s); g.quadraticCurveTo(x - .14 * s, ground - .78 * s, x - .03 * s, ground - .9 * s); g.lineTo(x, ground - .74 * s); g.lineTo(x + .03 * s, ground - .9 * s); g.quadraticCurveTo(x + .14 * s, ground - .78 * s, x, ground - .6 * s); g.fill();
  g.strokeStyle = PAINT.ink; g.lineWidth = .012 * s; g.stroke();
}

// one small sign of picture-writing, in a box of size s centred on (x, y)
function glyph(g, x, y, s, col) {
  if (HIERO.ok) return sign(g, SIGNS[(Math.random() * SIGNS.length) | 0], x, y, s, col);
  g.save(); g.translate(x, y); g.scale(s / 20, s / 20); g.fillStyle = g.strokeStyle = col; g.lineWidth = 2.4; g.lineCap = 'round'; g.lineJoin = 'round';
  const t = (Math.random() * 10) | 0; g.beginPath();
  if (t === 0) { g.ellipse(0, -4, 3.5, 5, 0, 0, 7); g.moveTo(0, 1); g.lineTo(0, 10); g.moveTo(-6, 3); g.lineTo(6, 3); g.stroke(); }                 // ankh
  else if (t === 1) { for (const dy of [-5, 0, 5]) { g.moveTo(-9, dy); for (let k = 0; k < 6; k++) g.lineTo(-9 + (k + 1) * 3, dy + (k % 2 ? 2.5 : -2.5)); } g.stroke(); } // water
  else if (t === 2) { g.moveTo(-9, 0); g.quadraticCurveTo(0, -9, 9, 0); g.quadraticCurveTo(0, 7, -9, 0); g.stroke(); disc(g, 0, 0, 2.6, col); }       // eye
  else if (t === 3) { g.ellipse(-1, 0, 6, 4, 0, 0, 7); g.fill(); disc(g, 6, -4, 2.6, col); poly(g, [[8, -4], [11, -3], [8, -2.5]], col); g.fillRect(-2, 3, 1.6, 6); g.fillRect(1, 3, 1.6, 6); } // bird
  else if (t === 4) { g.moveTo(-2, 9); g.quadraticCurveTo(-4, -4, 3, -9); g.quadraticCurveTo(6, -2, 0, 9); g.fill(); }                                // feather
  else if (t === 5) { g.arc(0, 0, 7, 0, 7); g.stroke(); disc(g, 0, 0, 2.4, col); }                                                               // sun
  else if (t === 6) { g.moveTo(-9, 5); g.quadraticCurveTo(-4, -8, 0, 2); g.quadraticCurveTo(4, 9, 9, -4); g.stroke(); disc(g, 9, -5, 2, col); }       // snake
  else if (t === 7) { g.fillRect(-8, 3, 16, 3); g.fillRect(-6, -7, 2.6, 10); g.fillRect(-1.3, -7, 2.6, 10); g.fillRect(3.4, -7, 2.6, 10); }           // reeds
  else if (t === 8) { g.moveTo(-8, 7); g.lineTo(0, -8); g.lineTo(8, 7); g.closePath(); g.stroke(); }                                              // hill
  else { g.rect(-7, -5, 14, 10); g.stroke(); g.fillRect(-7, -1, 14, 2); }                                                                       // house
  g.restore();
}
// a striding figure in the classic pose: head and legs in profile, shoulders square on.
// Units: 10 tall, feet on the ground line, facing +x.
function figure(g, x, ground, h, dir, kind) {
  g.save(); g.translate(x, ground); g.scale(dir * h / 10, -h / 10);
  const skin = kind === 'jackal' ? PAL.ink : kind === 'falcon' ? PAL.skin : (Math.random() < .3 ? '#c98a3e' : PAL.skin);
  g.fillStyle = '#3a2a10'; g.fillRect(2.38, 0, .16, 8.9); disc(g, 2.46, 9.1, .3, PAL.gold);                // staff
  poly(g, [[-.95, 0], [-.2, 0], [.1, 4.2], [-.65, 4.2]], skin); poly(g, [[.45, 0], [1.25, 0], [.75, 4.2], [0, 4.2]], skin);   // legs
  poly(g, [[-.95, 0], [.35, 0], [.35, .32], [-.95, .32]], skin); poly(g, [[.45, 0], [1.9, 0], [1.9, .32], [.45, .32]], skin); // feet
  poly(g, [[-.85, 3.3], [1.2, 3.3], [.75, 5.3], [-.6, 5.3]], PAL.white);                                   // kilt
  poly(g, [[.2, 3.3], [.75, 3.3], [.55, 5.1], [.35, 5.1]], PAL.gold);
  poly(g, [[-.62, 5.1], [.78, 5.1], [.78, 5.42], [-.62, 5.42]], Math.random() < .5 ? PAL.teal : PAL.red);  // belt
  poly(g, [[-.55, 5.4], [.7, 5.4], [1.3, 7.6], [-1.2, 7.6]], skin);                                        // chest
  poly(g, [[-1.2, 7.6], [-.86, 7.6], [-1.0, 4.9], [-1.32, 4.9]], skin);                                    // back arm
  poly(g, [[1.3, 7.6], [.95, 7.2], [2.3, 5.95], [2.55, 6.3]], skin);                                       // front arm, on the staff
  g.strokeStyle = PAL.ink; g.lineWidth = .1; g.beginPath(); g.ellipse(-1.16, 4.25, .22, .32, 0, 0, 7); g.moveTo(-1.16, 3.93); g.lineTo(-1.16, 3.3); g.moveTo(-1.45, 3.7); g.lineTo(-.87, 3.7); g.stroke(); // ankh in hand
  poly(g, [[-.8, 7.62], [.9, 7.62], [.55, 6.95], [-.45, 6.95]], PAL.teal); poly(g, [[-.6, 7.62], [.7, 7.62], [.45, 7.25], [-.35, 7.25]], PAL.gold); // collar
  poly(g, [[-.12, 7.6], [.42, 7.6], [.42, 8.2], [-.12, 8.2]], skin);                                       // neck
  if (kind === 'jackal') {
    poly(g, [[-.5, 8.0], [.6, 8.0], [1.9, 8.55], [1.85, 8.85], [.75, 9.3], [-.4, 9.3]], PAL.ink);
    poly(g, [[-.35, 9.2], [-.2, 10.5], [.1, 9.3]], PAL.ink); poly(g, [[.15, 9.3], [.4, 10.5], [.6, 9.2]], PAL.ink);
    poly(g, [[-.7, 9.0], [-.1, 9.0], [-.3, 7.3], [-.95, 7.3]], PAL.blue); disc(g, .75, 8.95, .1, PAL.gold);
  } else if (kind === 'falcon') {
    disc(g, .2, 8.75, .72, PAL.white); poly(g, [[.8, 8.95], [1.45, 8.55], [.85, 8.4]], PAL.gold);
    poly(g, [[-.7, 9.1], [-.1, 9.2], [-.3, 7.3], [-.95, 7.3]], PAL.blue); disc(g, .5, 8.9, .13, PAL.ink); disc(g, .2, 10.2, .62, PAL.red);
    g.strokeStyle = PAL.gold; g.lineWidth = .12; g.beginPath(); g.arc(.2, 10.2, .62, 0, 7); g.stroke();
  } else {
    disc(g, .2, 8.75, .72, skin);
    poly(g, [[-.62, 9.25], [.5, 9.5], [.05, 8.7], [-.25, 7.5], [-.9, 7.5]], PAL.ink);                      // wig
    if (kind === 'king') { poly(g, [[-.55, 9.2], [.85, 9.2], [.7, 10.1], [-.1, 11.0], [-.5, 10.6]], PAL.white); poly(g, [[-.55, 9.2], [.9, 9.2], [.85, 9.6], [-.55, 9.6]], PAL.red); disc(g, .95, 9.55, .16, PAL.gold); }
    else poly(g, [[-.6, 9.1], [.85, 9.1], [.85, 9.3], [-.6, 9.3]], PAL.gold);
    g.fillStyle = PAL.ink; g.fillRect(.3, 8.82, .5, .1);                                                    // eye
  }
  g.restore();
}
function emblem(g, cx, cy, s) {
  // without the font only the winged sun can be drawn well
  const t = HIERO.ok ? (Math.random() * 4) | 0 : 0; g.save(); g.translate(cx, cy); g.scale(s / 100, s / 100); g.lineCap = 'round';
  if (t === 3) {           // a king's name in its cartouche, under the sun, with "life" either side
    g.fillStyle = PAL.white; g.beginPath(); g.roundRect(-52, -150, 104, 270, 52); g.fill();
    g.strokeStyle = PAL.ink; g.lineWidth = 12; g.stroke(); g.strokeStyle = PAL.gold; g.lineWidth = 5; g.stroke();
    g.fillStyle = PAL.ink; g.fillRect(-60, 124, 120, 12);
    for (let k = 0; k < 4; k++) sign(g, SIGNS[(Math.random() * SIGNS.length) | 0], 0, -100 + k * 58, 54, [PAL.ink, PAL.red, PAL.blue, PAL.ink][k]);
    disc(g, 0, -182, 24, PAL.red); g.strokeStyle = PAL.gold; g.lineWidth = 5; g.beginPath(); g.arc(0, -182, 24, 0, 7); g.stroke();
    for (const d of [-1, 1]) sign(g, SACRED[0], d * 104, -10, 90, PAL.blue);
  } else if (t === 0) {           // winged sun, the same painting as over the doorways
    tex.sunArt = tex.sunArt || wingedSunTexture().image; g.drawImage(tex.sunArt, -170, -60, 340, 85);
  } else if (t === 1) {    // the wedjat, the healed eye of Horus: brow and lid in lapis, the eye itself white
    paintedSign(g, 0x13080, 0, 60, 120, 1, null, (fy, small, head, fx) => Math.abs(fx - .5) < .1 && fy < .4 ? PAINT.ink : small ? PAINT.blue : PAINT.linen);
    disc(g, 0, -120, 26, PAL.red); g.strokeStyle = PAL.gold; g.lineWidth = 5; g.beginPath(); g.arc(0, -120, 26, 0, 7); g.stroke();
  } else {                 // the scarab rolling the sun up out of the dark: lapis shell, gold markings
    paintedSign(g, 0x131A3, 0, 90, 170, 1, null, (fy, small) => small ? PAINT.gold : PAINT.blue);
    disc(g, 0, -118, 28, PAL.red); g.strokeStyle = PAL.gold; g.lineWidth = 5; g.beginPath(); g.arc(0, -118, 28, 0, 7); g.stroke();
  }
  g.restore();
}
function stripes(g, y, h, W, cols) { const sh = h / cols.length; cols.forEach((c, i) => { g.fillStyle = c; g.fillRect(0, y + i * sh, W, sh + 1); }); }
function spearFrieze(g, y, h, W, step) {          // row of spear-top ornaments
  for (let x = step / 2, i = 0; x < W; x += step, i++) {
    const c = [PAL.teal, PAL.red, PAL.blue][i % 3];
    poly(g, [[x - step * .32, y + h], [x - step * .36, y + h * .45], [x, y + h * .04], [x + step * .36, y + h * .45], [x + step * .32, y + h]], c);
    poly(g, [[x - step * .12, y + h], [x - step * .14, y + h * .5], [x, y + h * .22], [x + step * .14, y + h * .5], [x + step * .12, y + h]], PAL.gold);
    disc(g, x, y + h * .78, step * .13, PAL.red); g.fillStyle = PAL.ink; g.fillRect(x - step * .36, y + h * .9, step * .72, h * .05);
  }
}
function age(g, W, H, amount = 1) {                // paint loss, grime and cracks
  for (let i = 0; i < 70 * amount; i++) { const x = Math.random() * W, y = Math.random() * H, r = rnd(8, 46); const gr = g.createRadialGradient(x, y, 1, x, y, r); gr.addColorStop(0, 'rgba(214,190,140,' + rnd(.25, .6) + ')'); gr.addColorStop(1, 'rgba(214,190,140,0)'); g.fillStyle = gr; g.fillRect(x - r, y - r, r * 2, r * 2); }
  for (let i = 0; i < 2600 * amount; i++) { g.fillStyle = Math.random() < .5 ? 'rgba(40,26,10,' + rnd(.05, .2) + ')' : 'rgba(240,220,170,' + rnd(.05, .2) + ')'; g.fillRect(Math.random() * W, Math.random() * H, rnd(1, 4), rnd(1, 3)); }
  g.strokeStyle = 'rgba(40,24,8,.55)'; g.lineWidth = 2;
  for (let i = 0; i < 7 * amount; i++) { let x = Math.random() * W, y = Math.random() * H * .6; g.beginPath(); g.moveTo(x, y); for (let k = 0; k < rnd(5, 14); k++) { x += rnd(-22, 22); y += rnd(10, 34); g.lineTo(x, y); } g.stroke(); }
  const v = g.createLinearGradient(0, 0, 0, H); v.addColorStop(0, 'rgba(20,10,2,.42)'); v.addColorStop(.16, 'rgba(20,10,2,0)'); v.addColorStop(.8, 'rgba(20,10,2,0)'); v.addColorStop(1, 'rgba(20,10,2,.5)');
  g.fillStyle = v; g.fillRect(0, 0, W, H);
}
const SEAM_ROWS = 5, SEAM_COLS = 7;
function seams(g, W, H, style, lw) {                // the stone courses under the plaster (shared with the bump map)
  g.strokeStyle = style; g.lineWidth = lw; g.beginPath();
  for (let r = 0; r <= SEAM_ROWS; r++) { const y = r * H / SEAM_ROWS; g.moveTo(0, y); g.lineTo(W, y); if (r < SEAM_ROWS) for (let c = 0; c <= SEAM_COLS; c++) { const x = (c + (r % 2) * .5) * W / SEAM_COLS; g.moveTo(x, y); g.lineTo(x, y + H / SEAM_ROWS); } }
  g.stroke();
}
function finish(c, aniso = 8) { const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = aniso; t.wrapS = t.wrapT = THREE.RepeatWrapping; return t; }
function muralTexture() {
  const W = 2048, H = 1024, c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d');
  g.fillStyle = PAL.plaster; g.fillRect(0, 0, W, H);
  for (let i = 0; i < 500; i++) { g.fillStyle = 'rgba(' + (Math.random() < .5 ? '255,240,200' : '150,110,60') + ',' + rnd(.03, .09) + ')'; g.fillRect(Math.random() * W, Math.random() * H, rnd(20, 120), rnd(6, 40)); }
  const top = 176, base = 846;                       // the picture register sits between these lines
  // upper frieze
  stripes(g, 0, 26, W, [PAL.ink, PAL.gold]); spearFrieze(g, 28, 104, W, 58); stripes(g, 134, 36, W, [PAL.ink, PAL.red, PAL.gold, PAL.teal, PAL.ink]);
  // dado
  stripes(g, base + 6, 40, W, [PAL.ink, PAL.gold, PAL.red, PAL.gold, PAL.ink]); g.fillStyle = '#6e2a14'; g.fillRect(0, base + 46, W, H - base - 46);
  for (let x = 20; x < W; x += 92) { poly(g, [[x, H - 16], [x + 30, base + 62], [x + 60, H - 16]], '#8a3a1c'); poly(g, [[x + 16, H - 16], [x + 30, base + 96], [x + 44, H - 16]], PAL.gold); }
  g.fillStyle = PAL.ink; g.fillRect(0, H - 16, W, 16);
  // the register: scenes side by side
  let x = 30, last = '';
  while (x < W - 120) {
    let kind = ['figs', 'text', 'figs', 'emblem'][(Math.random() * 4) | 0]; if (kind === last && kind !== 'figs') kind = 'figs'; last = kind;
    if (kind === 'figs' && HIERO.ok) {
      // the king before a god: he stands with staff and mace, an offering table between them, the god enthroned
      // on a low dais; a short column of text above each names them
      const sw = 600; if (x + sw > W - 20) break;
      const flip = Math.random() < .5, at = f => flip ? x + sw - f : x + f, face = d => flip ? -d : d;
      const pick = a => a[(Math.random() * a.length) | 0], [god, head] = pick(FIGS.god), dais = 26;
      paintedSign(g, pick(FIGS.king), at(120), base, 540, face(-1));
      offeringTable(g, at(300), base, 300);
      poly(g, [[at(380), base], [at(560), base], [at(560), base - dais], [at(380), base - dais]], PAINT.blue); g.fillStyle = PAINT.gold; g.fillRect(Math.min(at(380), at(560)), base - dais, 180, 6);
      paintedSign(g, god, at(470), base - dais, 430, face(1), head, godColour);
      for (const [cx, rows] of [[at(120), 2], [at(470), 3]]) for (let r = 0; r < rows; r++) for (const dx of [-26, 26]) glyph(g, cx + dx, top + 40 + r * 52, 40, [PAL.ink, PAL.blue, PAL.red][(Math.random() * 3) | 0]);
      g.fillStyle = PAL.ink; g.fillRect(Math.min(at(60), at(540)), top + 14, 480, 3);
      x += sw + 14;
    } else if (kind === 'figs') {
      const n = 2 + ((Math.random() * 2) | 0), dir = Math.random() < .5 ? 1 : -1, gap = 190; if (x + n * gap > W - 20) break;
      for (let i = 0; i < n; i++) {
        const fx = x + gap * (i + .5), kinds = ['man', 'man', 'king', 'jackal', 'falcon'];
        figure(g, fx - dir * 20, base, 470, dir, kinds[(Math.random() * kinds.length) | 0]);
        for (let k = 0; k < 4; k++) glyph(g, fx - 66 + k * 44, top + 44, 34, [PAL.ink, PAL.red, PAL.blue, PAL.green][(Math.random() * 4) | 0]);   // caption
        for (let k = 0; k < 3; k++) glyph(g, fx - 44 + k * 44, top + 92, 34, [PAL.ink, PAL.red, PAL.blue][(Math.random() * 3) | 0]);
      }
      x += n * gap + 14;
    } else if (kind === 'text') {
      const cols = 2 + ((Math.random() * 3) | 0), cw = 62; if (x + cols * cw > W - 20) break;
      g.fillStyle = 'rgba(240,226,180,.55)'; g.fillRect(x, top + 14, cols * cw, base - top - 22);
      for (let i = 0; i <= cols; i++) { g.fillStyle = i % 2 ? PAL.red : PAL.blue; g.fillRect(x + i * cw - 3, top + 14, 6, base - top - 22); }
      for (let i = 0; i < cols; i++) for (let y = top + 50; y < base - 30; y += 54) glyph(g, x + i * cw + cw / 2, y, 40, [PAL.ink, PAL.ink, PAL.red, PAL.blue, PAL.green, PAL.teal][(Math.random() * 6) | 0]);
      x += cols * cw + 24;
    } else {
      const pw = 330; if (x + pw > W - 20) break;
      g.strokeStyle = PAL.red; g.lineWidth = 7; g.strokeRect(x + 6, top + 60, pw - 12, base - top - 110); g.strokeStyle = PAL.gold; g.lineWidth = 4; g.strokeRect(x + 18, top + 72, pw - 36, base - top - 134);
      emblem(g, x + pw / 2, (top + base) / 2 + 10, 150);
      for (let k = 0; k < 6; k++) glyph(g, x + 46 + k * 48, top + 34, 32, PAL.ink);
      x += pw + 24;
    }
  }
  seams(g, W, H, 'rgba(60,38,14,.18)', 3); age(g, W, H, .22);     // a touch of age, not grime: the style is clean
  return finish(c);
}
function wallBumpTexture() {
  const W = 1024, H = 512, c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d');
  g.fillStyle = '#8a8a8a'; g.fillRect(0, 0, W, H);
  for (let i = 0; i < 5000; i++) { g.fillStyle = 'rgba(' + (Math.random() < .5 ? '0,0,0' : '255,255,255') + ',' + rnd(.03, .12) + ')'; g.fillRect(Math.random() * W, Math.random() * H, rnd(1, 5), rnd(1, 4)); }
  seams(g, W, H, '#2a2a2a', 4);
  const t = finish(c, 4); t.colorSpace = THREE.NoColorSpace; return t;
}
function starCeilingTexture() {
  const S = 512, c = document.createElement('canvas'); c.width = c.height = S; const g = c.getContext('2d');
  // the night sky of the tomb ceilings: deep blue with rows of thin five-armed ochre stars, the paint flaking with age
  g.fillStyle = '#0f1c3e'; g.fillRect(0, 0, S, S);
  for (let i = 0; i < 260; i++) { const x = rnd(0, S), y = rnd(0, S), r = rnd(10, 50), gr = g.createRadialGradient(x, y, 1, x, y, r); gr.addColorStop(0, `rgba(${Math.random() < .5 ? '40,70,140' : '5,10,26'},${rnd(.1, .3)})`); gr.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = gr; g.fillRect(x - r, y - r, r * 2, r * 2); }
  const N = 8;
  for (let r = 0; r < N; r++) for (let q = 0; q < N; q++) {
    const x = (q + .5 + (r % 2) * .5) * S / N % S, y = (r + .5) * S / N, R = rnd(11, 13), rot = rnd(-.08, .08); g.beginPath();
    for (let k = 0; k < 10; k++) { const a = k * Math.PI / 5 - Math.PI / 2 + rot, rr = k % 2 ? R * .26 : R; g.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr); }
    g.closePath(); g.fillStyle = Math.random() < .85 ? '#e2b04a' : '#c8913a'; g.fill();
  }
  for (let i = 0; i < 14; i++) { const x = rnd(0, S), y = rnd(0, S), r = rnd(4, 16); g.fillStyle = `rgba(120,104,82,${rnd(.15, .35)})`; g.beginPath(); g.ellipse(x, y, r, r * rnd(.4, .9), rnd(0, 3), 0, 7); g.fill(); }   // flaked-off paint shows the plaster
  for (let i = 0; i < 1800; i++) { g.fillStyle = 'rgba(0,0,0,' + rnd(.05, .25) + ')'; g.fillRect(Math.random() * S, Math.random() * S, rnd(1, 5), rnd(1, 3)); }
  return finish(c, 4);
}
// The winged sun of Behdet that guards every temple doorway: a red disc in gold, two rearing cobras,
// and long wings of gold, lapis and turquoise feathers. Drawn on transparent ground for a plane on the lintel.
function wingedSunTexture() {
  const W = 1024, H = 256, c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d'), cx = W / 2;
  const rows = [{ y: 92, h: 30, len: 300, cols: ['#e3ad3c', '#b8862a'] }, { y: 122, h: 30, len: 400, cols: ['#21468f', '#e3ad3c'] }, { y: 152, h: 38, len: 490, cols: ['#2c9a92', '#e3ad3c', '#21468f', '#e3ad3c'] }];
  for (const d of [-1, 1]) {
    for (const r of rows) {
      const n = Math.round(r.len / 22);
      for (let i = 0; i < n; i++) {
        const x0 = cx + d * (60 + i * (r.len - 60) / n), x1 = cx + d * (60 + (i + 1) * (r.len - 60) / n), droop = (i / n) ** 2 * 26, tip = i === n - 1 ? r.h * .5 : 0;
        poly(g, [[x0, r.y + droop], [x1, r.y + droop + (i + 1 === n ? tip : 0)], [x1, r.y + r.h + droop - tip * .2], [x0, r.y + r.h + droop]], r.cols[i % r.cols.length]);
      }
      g.strokeStyle = '#1e1a14'; g.lineWidth = 2.5; g.beginPath(); for (let i = 0; i <= 20; i++) { const k = i / 20, x = cx + d * (60 + k * (r.len - 60)); g.lineTo(x, r.y + k * k * 26); } g.stroke();
    }
    // cobra rising from the disc
    g.fillStyle = '#2c9a92'; g.beginPath(); g.moveTo(cx + d * 52, 200); g.quadraticCurveTo(cx + d * 90, 170, cx + d * 74, 130); g.quadraticCurveTo(cx + d * 66, 104, cx + d * 80, 92); g.lineTo(cx + d * 96, 98); g.quadraticCurveTo(cx + d * 84, 120, cx + d * 92, 140); g.quadraticCurveTo(cx + d * 104, 182, cx + d * 60, 214); g.closePath(); g.fill();
    g.strokeStyle = '#e3ad3c'; g.lineWidth = 3; g.stroke();
  }
  disc(g, cx, 140, 62, '#e3ad3c'); disc(g, cx, 140, 52, '#b3361c');
  const sh = g.createRadialGradient(cx - 16, 122, 4, cx, 140, 52); sh.addColorStop(0, 'rgba(255,200,140,.45)'); sh.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = sh; g.beginPath(); g.arc(cx, 140, 52, 0, 7); g.fill();
  g.globalCompositeOperation = 'destination-out';   // wear: chips of paint gone from the gilding
  for (let i = 0; i < 260; i++) { g.fillStyle = `rgba(0,0,0,${rnd(.2, .7)})`; g.fillRect(rnd(0, W), rnd(60, 220), rnd(1, 4), rnd(1, 3)); }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; return t;
}
// the gorge cornice that crowns Egyptian doorways and temple walls: upright bands of colour divided by
// gold, over a rounded torus moulding bound with a spiral ribbon
function corniceTexture() {
  const W = 128, H = 256, c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d');
  const cols = [PAL.blue, PAL.teal, PAL.red];
  for (let i = 0; i < 3; i++) { g.fillStyle = cols[i]; g.fillRect(0, i * H / 3, W, H / 3); g.fillStyle = PAL.gold; g.fillRect(0, i * H / 3, W, 8); }
  for (let i = 0; i < 700; i++) { g.fillStyle = `rgba(${Math.random() < .6 ? '20,12,4' : '240,220,170'},${rnd(.05, .2)})`; g.fillRect(rnd(0, W), rnd(0, H), rnd(1, 4), rnd(1, 3)); }
  return finish(c, 4);
}
function corniceGeo(width) {
  // profile: x = how far it stands out from the wall, y = height. A round torus at the foot, then the
  // gorge curving up and out to a flat top
  const s = new THREE.Shape(); s.moveTo(0, 0); s.lineTo(.06, 0); s.absarc(.06, .07, .07, -Math.PI / 2, Math.PI / 2, false); s.lineTo(.08, .14);
  s.quadraticCurveTo(.1, .36, .46, .46); s.lineTo(.46, .52); s.lineTo(0, .52); s.closePath();
  const geo = new THREE.ExtrudeGeometry(s, { depth: width, bevelEnabled: false, curveSegments: 10 });
  geo.rotateY(-Math.PI / 2); geo.translate(width / 2, 0, 0); return geo;
}

// ---------- stone relief ----------
// Tileable value noise (several octaves), a height map of pitted, chiselled stone built from it, and a normal
// map made from that height, so surfaces have grain and hollows that catch and lose the light.
function tileNoise(S, octaves = [[4, 1], [8, .5], [16, .3], [32, .16], [64, .08], [128, .04]]) {
  const out = new Float32Array(S * S); let total = 0;
  for (const [n, amp] of octaves) {
    const grid = new Float32Array(n * n).map(() => Math.random()); total += amp;
    for (let y = 0; y < S; y++) { const gy = y / S * n, y0 = gy | 0, fy = gy - y0, sy = fy * fy * (3 - 2 * fy), y1 = (y0 + 1) % n;
      for (let x = 0; x < S; x++) { const gx = x / S * n, x0 = gx | 0, fx = gx - x0, sx = fx * fx * (3 - 2 * fx), x1 = (x0 + 1) % n;
        const a = grid[y0 * n + x0], b = grid[y0 * n + x1], c = grid[y1 * n + x0], d = grid[y1 * n + x1];
        out[y * S + x] += amp * ((a + (b - a) * sx) * (1 - sy) + (c + (d - c) * sx) * sy); } }
  }
  for (let i = 0; i < out.length; i++) out[i] /= total; return out;
}
// rough stone: broad undulation, fine grain, pits and chisel strokes. Values 0..1, tileable, W x H (H divides W)
function stoneHeight(W, H, pits = 1) {
  const S = Math.max(W, H), n = tileNoise(S), h = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) h[y * W + x] = n[(y % S) * S + (x % S)];
  for (let i = 0; i < 260 * pits; i++) {                     // pits and chips
    const cx = rnd(0, W), cy = rnd(0, H), r = rnd(1.5, 7), d = rnd(.08, .25);
    for (let y = -r; y <= r; y++) for (let x = -r; x <= r; x++) { const q = 1 - Math.hypot(x, y) / r; if (q > 0) { const px = ((cx + x) % W + W) % W | 0, py = ((cy + y) % H + H) % H | 0; h[py * W + px] -= d * q * q; } }
  }
  for (let i = 0; i < 40 * pits; i++) {                      // chisel strokes
    let x = rnd(0, W), y = rnd(0, H); const a = rnd(0, 6.28), len = rnd(8, 30), d = rnd(.04, .1);
    for (let k = 0; k < len; k++) { x += Math.cos(a); y += Math.sin(a); const px = ((x % W) + W) % W | 0, py = ((y % H) + H) % H | 0; h[py * W + px] -= d; }
  }
  return h;
}
function normalFromHeight(h, W, H, strength) {
  const c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d'), img = g.createImageData(W, H), d = img.data;
  const at = (x, y) => h[((y + H) % H) * W + ((x + W) % W)];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const dx = (at(x + 1, y) - at(x - 1, y)) * strength, dy = (at(x, y + 1) - at(x, y - 1)) * strength, l = Math.hypot(dx, dy, 1), i = (y * W + x) * 4;
    d[i] = (-dx / l * .5 + .5) * 255; d[i + 1] = (dy / l * .5 + .5) * 255; d[i + 2] = (1 / l * .5 + .5) * 255; d[i + 3] = 255;
  }
  g.putImageData(img, 0, 0); const t = finish(c, 8); t.colorSpace = THREE.NoColorSpace; return t;
}
// The walls: dressed sandstone in honey and gold, laid as irregular ashlar, some blocks carved in sunk relief
// (columns of signs in a cartouche frame, framed panels of text, a single great sign) and the odd recessed
// niche. The colour is the stone's own; the carving reads by light and shadow through the normal map.
function carvedWall() {
  const W = 2048, H = 1024, mk = () => { const c = document.createElement('canvas'); c.width = W; c.height = H; return [c, c.getContext('2d')]; };
  const [cc, g] = mk(), [mc, m] = mk();                    // colour; carving mask (white = cut away)
  const blocks = [];
  for (let y = 0; y < H - 1;) {
    let rh = rnd(150, 270); if (H - (y + rh) < 120) rh = H - y;
    for (let x = -rnd(0, 200); x < W;) {
      let bw = rnd(190, 520); if (W - (x + bw) < 120) bw = W - x;
      if (Math.random() < .16 && rh > 190) { const a = rnd(.4, .6); blocks.push([x, y, bw, rh * a], [x, y + rh * a, bw, rh * (1 - a)]); } else blocks.push([x, y, bw, rh]);
      x += bw;
    }
    y += rh;
  }
  const n = tileNoise(512, [[4, 1], [8, .5], [16, .3], [32, .15], [64, .08], [128, .05]]);
  g.fillStyle = '#5e3a1c'; g.fillRect(0, 0, W, H);                // the joints
  const niches = [], greats = [];
  for (let k = 0, n = 1 + (Math.random() < .5 ? 1 : 0); k < n; k++) greats.push(260 + (rnd(0, W - 520) + (k ? W / 2 : 0)) % (W - 520));    // a great carved figure or two
  for (const [x, y, bw, bh] of blocks) {
    const t = rnd(-18, 18), x0 = Math.max(0, x) + 3, x1 = Math.min(W, x + bw) - 3, y0 = y + 3, y1 = y + bh - 3;
    const gr = g.createLinearGradient(x0, y0, x1, y1); gr.addColorStop(0, `rgb(${228 + t},${172 + t},${102 + t * .7})`); gr.addColorStop(1, `rgb(${194 + t},${136 + t},${72 + t * .7})`);
    g.fillStyle = gr; g.fillRect(x0, y0, x1 - x0, y1 - y0);
    for (let k = 0; k < 4; k++) { const cx = rnd(x0, x1), cy = rnd(y0, y1), r = rnd(20, 70); const rg = g.createRadialGradient(cx, cy, 1, cx, cy, r); rg.addColorStop(0, `rgba(${Math.random() < .5 ? '255,232,180' : '150,96,48'},.14)`); rg.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = rg; g.fillRect(cx - r, cy - r, 2 * r, 2 * r); }
    for (let k = 0; k < 4; k++) {                                // small bites out of the edges and corners
      const side = (Math.random() * 4) | 0, ex = side === 0 ? x0 : side === 1 ? x1 : rnd(x0, x1), ey = side > 1 ? (side === 2 ? y0 : y1) : rnd(y0, y1), r = rnd(3, 9);
      m.fillStyle = 'rgba(255,255,255,.55)'; m.beginPath(); m.ellipse(ex, ey, r * rnd(1, 2), r, rnd(0, 3), 0, 7); m.fill(); }
    const w = x1 - x0, h = y1 - y0, cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, roll = Math.random();
    if (w < 150 || greats.some(gx => Math.abs(cx - gx) < 300)) continue;
    m.strokeStyle = m.fillStyle = '#fff'; m.lineWidth = 5;
    if (roll < .1 && w > 220 && h > 170) niches.push([cx - w * .16, y0 + h * .3, w * .32, h * .55]);
    else if (roll < .28 && h > 180) {                       // a column of signs in a cartouche frame
      const cw = Math.min(110, w * .3), top = y0 + 24, bot = y1 - 24; m.strokeRect(cx - cw / 2, top, cw, bot - top);
      for (let yy = top + 40; yy < bot - 20; yy += 58) sign(m, SIGNS[(Math.random() * SIGNS.length) | 0], cx, yy, 46, '#fff');
    } else if (roll < .42) {                                 // a framed panel of text
      const pw = w * .72, ph = h * .62; m.strokeRect(cx - pw / 2, cy - ph / 2, pw, ph);
      const rows = Math.max(1, Math.round(ph / 64)), cols = Math.max(2, Math.round(pw / 64));
      for (let r = 0; r < rows; r++) for (let q = 0; q < cols; q++) sign(m, SIGNS[(Math.random() * SIGNS.length) | 0], cx - pw / 2 + (q + .5) * pw / cols, cy - ph / 2 + (r + .5) * ph / rows, Math.min(44, pw / cols * .8), '#fff');
    } else if (roll < .5 && h > 170) {                       // a single great sign
      const pick = [...FIGS.king, ...FIGS.god.map(gd => gd[0]), 0x132F9, 0x13080, 0x131A3];
      sign(m, String.fromCodePoint(pick[(Math.random() * pick.length) | 0]), cx, cy, h * .78, '#fff');
    }
  }
  for (const gx of greats) {                                  // a god or king carved across the courses, twice a man's height
    const all = [...FIGS.king, ...FIGS.god.map(gd => gd[0])];
    m.save(); m.lineWidth = 0; sign(m, String.fromCodePoint(all[(Math.random() * all.length) | 0]), gx, H * .52, H * .72, '#fff'); m.restore();
  }
  // height: the stone's grain, the joints cut as V grooves, the carving sunk, niches deep
  const hc = document.createElement('canvas'); hc.width = W; hc.height = H; const hg = hc.getContext('2d'); hg.filter = 'blur(1.4px)'; hg.drawImage(mc, 0, 0);
  const md = hg.getImageData(0, 0, W, H).data, col = g.getImageData(0, 0, W, H), cd = col.data, hgt = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) {
    const x = i % W, y = (i / W) | 0, gn = n[(y & 511) * 512 + (x & 511)], cut = md[i * 4] / 255, joint = cd[i * 4] < 110 ? 1 : 0;
    hgt[i] = gn * .55 - cut * .45 - joint * .5;
    const k = (.9 + .2 * gn) * (1 - cut * .2); cd[i * 4] *= k; cd[i * 4 + 1] *= k; cd[i * 4 + 2] *= k;
  }
  for (const [x, y, w, h] of niches) for (let yy = y | 0; yy < y + h; yy++) for (let xx = x | 0; xx < x + w; xx++) { const i = yy * W + xx; hgt[i] -= 1.2; cd[i * 4] *= .55; cd[i * 4 + 1] *= .5; cd[i * 4 + 2] *= .45; }
  g.putImageData(col, 0, 0);
  const map = finish(cc), nrm = normalFromHeight(hgt, W, H, 12);
  map.wrapS = map.wrapT = nrm.wrapS = nrm.wrapT = THREE.ClampToEdgeWrapping; return { map, nrm };
}
// the walls: the stone courses under the paint cut as real grooves, with grain and chips across the blocks
function wallReliefNormal() {
  const W = 1024, H = 512, h = stoneHeight(W, H, 1.2), rowH = H / SEAM_ROWS, colW = W / SEAM_COLS;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const r = Math.floor(y / rowH), dy = Math.min(y - r * rowH, (r + 1) * rowH - y), xs = x - (r % 2) * colW / 2, dx = Math.min(((xs % colW) + colW) % colW, colW - ((xs % colW) + colW) % colW);
    const d = Math.min(dx, dy); if (d < 7) h[y * W + x] -= .55 * Math.pow(1 - d / 7, 1.5);
  }
  return normalFromHeight(h, W, H, 20);
}
// The floor: stylised stone blocks, the way a painter draws them: soft pillowy edges, irregular sizes with
// the odd small block tucked in, each its own warm shade from cream to terracotta, laid in warm brown joints.
// Top faces sit at y = 0, so everything still stands on the floor.
const SLAB_TONES = [[.8, .68, .54], [.74, .62, .48], [.7, .56, .42], [.64, .52, .41], [.82, .72, .58], [.58, .46, .36], [.76, .64, .5], [.54, .43, .34]];
function slabFloorGeo() {
  const geos = [], GAP = .014, BEV = .06, T = .1;
  const block = (x0, s0, w, l) => {
    // no two blocks the same: each corner pulled in by its own amount, corners worn round to their own radius,
    // so the joints run uneven the way hand-laid stone does
    const i = GAP / 2 + BEV, c = [[x0 + i, s0 + i], [x0 + w - i, s0 + i], [x0 + w - i, s0 + l - i], [x0 + i, s0 + l - i]].map(([x, y], k) =>
      [x + (k === 0 || k === 3 ? 1 : -1) * rnd(0, .035), y + (k < 2 ? 1 : -1) * rnd(0, .035)]);
    const sh = new THREE.Shape(), mid = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    for (let k = 0; k < 4; k++) {
      const p = c[k], prev = c[(k + 3) % 4], next = c[(k + 1) % 4], r = rnd(.04, .1);
      const t0 = Math.min(.45, r / Math.hypot(p[0] - prev[0], p[1] - prev[1])), t1 = Math.min(.45, r / Math.hypot(next[0] - p[0], next[1] - p[1]));
      const a = mid(p, prev, t0), b = mid(p, next, t1);
      if (k === 0) sh.moveTo(a[0], a[1]); else sh.lineTo(a[0], a[1]);
      sh.quadraticCurveTo(p[0], p[1], b[0], b[1]);
      const e = mid(p, next, .5); sh.lineTo(e[0] + rnd(-.012, .012), e[1] + rnd(-.012, .012));   // a slightly uneven edge
    }
    sh.closePath();
    const geo = new THREE.ExtrudeGeometry(sh, { depth: T, bevelEnabled: true, bevelThickness: .04, bevelSize: BEV, bevelSegments: 4, curveSegments: 4 });
    geo.rotateX(-Math.PI / 2);
    // settle it a little unevenly: its own height and a hair of tilt about its centre
    const cx = x0 + w / 2, cz = -(s0 + l / 2); geo.translate(-cx, 0, -cz); geo.rotateX(rnd(-.018, .018)); geo.rotateZ(rnd(-.018, .018)); geo.translate(cx, -(T + .04) + rnd(-.01, .004), cz);
    const [r, g, b] = SLAB_TONES[(Math.random() * SLAB_TONES.length) | 0], k = rnd(.94, 1.04), col = new Float32Array(geo.attributes.position.count * 3);
    for (let q = 0; q < col.length; q += 3) { col[q] = r * k; col[q + 1] = g * k; col[q + 2] = b * k; }
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3)); geos.push(geo);
  };
  for (let s0 = 0; s0 < ROOM - .01;) {
    let rowL = rnd(.8, 1.3); if (ROOM - (s0 + rowL) < .55) rowL = ROOM - s0;
    for (let x0 = -KX; x0 < KX - .01;) {
      let w = rnd(.9, 1.6); if (KX - (x0 + w) < .5) w = KX - x0;
      if (Math.random() < .14 && w > .8) { const a = rnd(.4, .6); block(x0, s0, w, rowL * a); block(x0, s0 + rowL * a, w, rowL * (1 - a)); }   // two small blocks
      else block(x0, s0, w, rowL);
      x0 += w;
    }
    s0 += rowL;
  }
  return mergeGeometries(geos);
}
// the blocks' painted surface: soft light and dark blotches and a few cartoon cracks (dark line, light lip),
// over a gently undulating height so the light rolls across each block
function paintedStone() {
  const S = 512, c = document.createElement('canvas'); c.width = c.height = S; const g = c.getContext('2d');
  const n = tileNoise(S, [[3, 1], [6, .5], [12, .2]]), h = new Float32Array(S * S);
  const img = g.createImageData(S, S); for (let i = 0; i < S * S; i++) { const v = n[i]; h[i] = v; const k = .86 + .22 * v; img.data[i * 4] = 236 * k; img.data[i * 4 + 1] = 222 * k; img.data[i * 4 + 2] = 204 * k; img.data[i * 4 + 3] = 255; }
  g.putImageData(img, 0, 0);
  for (let i = 0; i < 26; i++) { const x = rnd(0, S), y = rnd(0, S), r = rnd(14, 46), lt = Math.random() < .5; g.fillStyle = lt ? 'rgba(255,240,215,.16)' : 'rgba(150,90,50,.13)'; g.beginPath(); g.ellipse(x, y, r, r * rnd(.5, .9), rnd(0, 3), 0, 7); g.fill(); }
  const cracks = [];
  for (let i = 0; i < 9; i++) { let x = rnd(0, S), y = rnd(0, S); const pts = [[x, y]], a0 = rnd(0, 6.28); for (let k = 0; k < rnd(3, 6); k++) { x += Math.cos(a0 + rnd(-.7, .7)) * rnd(10, 22); y += Math.sin(a0 + rnd(-.7, .7)) * rnd(10, 22); pts.push([x, y]); } cracks.push(pts); }
  for (const [col, w, dx] of [['rgba(255,236,205,.55)', 2.4, 1.6], ['rgba(120,64,32,.7)', 2.2, 0]]) for (const pts of cracks) { g.strokeStyle = col; g.lineWidth = w; g.lineCap = 'round'; g.lineJoin = 'round'; g.beginPath(); pts.forEach(([x, y], k) => k ? g.lineTo(x + dx, y + dx) : g.moveTo(x + dx, y + dx)); g.stroke(); }
  // cut the cracks into the height too
  const hc = document.createElement('canvas'); hc.width = hc.height = S; const hg = hc.getContext('2d'); hg.strokeStyle = '#fff'; hg.lineWidth = 3; hg.lineCap = 'round';
  for (const pts of cracks) { hg.beginPath(); pts.forEach(([x, y], k) => k ? hg.lineTo(x, y) : hg.moveTo(x, y)); hg.stroke(); }
  const hd = hg.getImageData(0, 0, S, S).data; for (let i = 0; i < S * S; i++) h[i] -= hd[i * 4 + 3] / 255 * .12;
  const map = finish(c, 8), nrm = normalFromHeight(h, S, S, 9); return { map, nrm };
}

// ---------- precious materials ----------
// Gold leaf: wherever a painted texture is gold, make it real metal. Reads the colour canvas and returns a
// texture for both roughnessMap (green) and metalnessMap (blue): gold pixels polished metal, the rest `rough`.
function goldLeaf(c, rough) {
  const W = c.width, H = c.height, src = c.getContext('2d').getImageData(0, 0, W, H).data;
  const o = document.createElement('canvas'); o.width = W; o.height = H; const og = o.getContext('2d'), img = og.createImageData(W, H), d = img.data;
  for (let i = 0; i < W * H * 4; i += 4) {
    const r = src[i], g = src[i + 1], b = src[i + 2], gold = r > 140 && g > 92 && r - b > 70 && g - b > 28 && r >= g;
    d[i] = 255; d[i + 1] = gold ? 105 : rough * 255; d[i + 2] = gold ? 255 : 0; d[i + 3] = 255;
  }
  og.putImageData(img, 0, 0); const t = finish(o, 4); t.colorSpace = THREE.NoColorSpace; return t;
}
const GOLD_LEAF = '#e2b04c', LAPIS = '#1f3f86';
function granite(g, W, H) {                            // polished black granite: near-black with dark and pale flecks
  const gr = g.createLinearGradient(0, 0, W, H); gr.addColorStop(0, '#1a1f30'); gr.addColorStop(1, '#10131e'); g.fillStyle = gr; g.fillRect(0, 0, W, H);
  for (let i = 0; i < W * H / 220; i++) { g.fillStyle = Math.random() < .7 ? `rgba(0,0,0,${rnd(.2, .6)})` : `rgba(${Math.random() < .5 ? '120,104,86' : '70,60,52'},${rnd(.15, .5)})`; g.fillRect(rnd(0, W), rnd(0, H), rnd(1, 3), rnd(1, 3)); }
  for (let i = 0; i < 6; i++) { g.strokeStyle = `rgba(90,78,64,${rnd(.08, .18)})`; g.lineWidth = rnd(.6, 1.6); let x = rnd(0, W), y = rnd(0, H); g.beginPath(); g.moveTo(x, y); for (let k = 0; k < 10; k++) { x += rnd(-30, 30); y += rnd(-30, 30); g.lineTo(x, y); } g.stroke(); }   // faint veins
}
function goldBands(g, y, h, W, n) { const cols = [GOLD_LEAF, LAPIS, GOLD_LEAF, '#9c3018', GOLD_LEAF, LAPIS, GOLD_LEAF]; stripes(g, y, h, W, cols.slice(0, n)); }
// pilasters and door jambs: black granite, gold-and-lapis bands top and bottom, gold lotus petals, and one
// column of gold-leaf hieroglyphs in a gold frame
function graniteColumnCanvas() {
  const W = 256, H = 1024, c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d');
  granite(g, W, H);
  goldBands(g, 0, 120, W, 7);
  for (let x = 16; x < W; x += 48) { poly(g, [[x, 214], [x + 16, 124], [x + 32, 214]], GOLD_LEAF); poly(g, [[x + 8, 206], [x + 16, 150], [x + 24, 206]], LAPIS); }
  goldBands(g, H - 110, 110, W, 5);
  g.strokeStyle = GOLD_LEAF; g.lineWidth = 5; g.strokeRect(72, 250, 112, H - 400);
  for (let y = 300; y < H - 170; y += 64) glyph(g, 128, y, 50, GOLD_LEAF);
  return c;
}
// the lintel: black granite with a gold-and-lapis frieze of spear tops between gold bands
function graniteLintelCanvas() {
  const W = 1024, H = 256, c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d');
  granite(g, W, H);
  goldBands(g, 0, 30, W, 3);
  for (let x = 32, i = 0; x < W; x += 64, i++) { poly(g, [[x - 20, 190], [x - 23, 112], [x, 52], [x + 23, 112], [x + 20, 190]], i % 2 ? LAPIS : GOLD_LEAF); poly(g, [[x - 8, 190], [x - 9, 120], [x, 92], [x + 9, 120], [x + 8, 190]], i % 2 ? GOLD_LEAF : LAPIS); }
  goldBands(g, 206, 50, W, 5);
  return c;
}
// the palm capital: upright fronds in lapis, teal and gold, gold bands at foot and lip
function capitalCanvas() {
  const W = 512, H = 256, c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d');
  const cols = [LAPIS, GOLD_LEAF, '#1f8f8a', GOLD_LEAF];
  for (let k = 0; k < 32; k++) { const x = k * W / 32; g.fillStyle = cols[k % 4]; g.fillRect(x, 0, W / 32 + 1, H); g.fillStyle = 'rgba(0,0,0,.35)'; g.fillRect(x, 0, 2, H); }
  for (let k = 0; k < 16; k++) { const x = (k + .5) * W / 16; poly(g, [[x - 14, H - 30], [x, 60], [x + 14, H - 30]], 'rgba(255,230,160,.25)'); }
  goldBands(g, 0, 30, W, 3); goldBands(g, H - 40, 40, W, 5);
  return c;
}
// black marble veined with gold, a band of lapis-and-gold leaves at the foot
function marbleCanvas() {
  const W = 512, H = 1024, c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d');
  const gr = g.createLinearGradient(0, 0, W, H); gr.addColorStop(0, '#1d1b19'); gr.addColorStop(.5, '#121110'); gr.addColorStop(1, '#1a1715'); g.fillStyle = gr; g.fillRect(0, 0, W, H);
  for (let i = 0; i < 900; i++) { g.fillStyle = `rgba(${Math.random() < .5 ? '60,56,52' : '0,0,0'},${rnd(.1, .3)})`; g.fillRect(rnd(0, W), rnd(0, H), rnd(1, 3), rnd(1, 3)); }
  const vein = (col, wmin, wmax, n) => { for (let i = 0; i < n; i++) { let x = rnd(0, W), y = rnd(0, H); g.strokeStyle = col; g.lineWidth = rnd(wmin, wmax); g.beginPath(); g.moveTo(x, y);
    for (let k = 0; k < 8; k++) { const nx = x + rnd(-80, 80), ny = y + rnd(30, 140); g.quadraticCurveTo(x + rnd(-60, 60), (y + ny) / 2, nx, ny); x = nx; y = ny; } g.stroke(); } };
  vein('rgba(150,140,130,.25)', .8, 2, 10); vein(GOLD_LEAF, .8, 2.4, 9);
  const band = H * .1; for (let k = 0; k < 16; k++) { const x = k * W / 16; g.fillStyle = k % 2 ? LAPIS : '#1f8f8a'; g.fillRect(x, H - band, W / 16, band); poly(g, [[x + 4, H - 6], [x + W / 32, H - band + 8], [x + W / 16 - 4, H - 6]], GOLD_LEAF); }
  g.fillStyle = GOLD_LEAF; g.fillRect(0, H - band - 6, W, 6); g.fillRect(0, 0, W, 8);
  return c;
}
// a column drum, fallen or broken out: plain granite at the cut ends, the gold inscription only on its side
function drumCanvas() {
  const W = 256, H = 512, c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d');
  // the pillars' and pedestals' sandstone, flecked and stained, its carving cut in
  g.fillStyle = '#a6784a'; g.fillRect(0, 0, W, H);
  for (let i = 0; i < 2600; i++) { g.fillStyle = `rgba(${Math.random() < .6 ? '120,100,72' : '255,250,236'},${rnd(.05, .2)})`; g.fillRect(rnd(0, W), rnd(0, H), rnd(1, 3), rnd(1, 3)); }
  for (let i = 0; i < 14; i++) { const x = rnd(0, W), y = rnd(0, H), r = rnd(14, 48), gr = g.createRadialGradient(x, y, 1, x, y, r); gr.addColorStop(0, 'rgba(150,120,84,.18)'); gr.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = gr; g.fillRect(x - r, y - r, 2 * r, 2 * r); }
  const MG = '#6e4c2c';                                   // carving: cut in, darker
  g.fillStyle = MG; g.fillRect(0, 96, W, 6); g.fillRect(0, H - 102, W, 6);
  g.strokeStyle = MG; g.lineWidth = 4; g.strokeRect(84, 120, 88, H - 240);
  for (let y = 150; y < H - 130; y += 56) glyph(g, 128, y, 42, MG);
  return c;
}
// the torus moulding's binding: a ribbon wound round the rod, gold and lapis on granite
function bindingCanvas() {
  const W = 64, H = 128, c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d');
  granite(g, W, H);
  for (let y = -H; y < H * 2; y += 32) { poly(g, [[0, y], [W, y + 40], [W, y + 52], [0, y + 12]], GOLD_LEAF); poly(g, [[0, y + 16], [W, y + 56], [W, y + 62], [0, y + 22]], LAPIS); }
  return c;
}

// A soft beam of light: brightest along its core as seen from the camera, melting away toward its edges and
// toward both ends, so a shaft reads as a gradient in the dusty air rather than a hard-edged cone.
function softBeam(color, opacity, screen = false) {
  const m = new THREE.ShaderMaterial({
    uniforms: { color: { value: new THREE.Color(color) }, opacity: { value: opacity } },
    vertexShader: `varying vec3 vN; varying vec3 vV; varying float vY; varying float vD;
      void main(){ vec4 mv = modelViewMatrix * vec4(position, 1.); vN = normalize(normalMatrix * normal); vV = normalize(-mv.xyz); vY = uv.y; vD = -mv.z; gl_Position = projectionMatrix * mv; }`,
    fragmentShader: `uniform vec3 color; uniform float opacity; varying vec3 vN; varying vec3 vV; varying float vY; varying float vD;
      void main(){ float edge = pow(abs(dot(normalize(vN), normalize(vV))), 3.2) * (1. - smoothstep(15., 22., vD));   // softer edges; far beams fade so they never stack
        float ends = smoothstep(0., .35, vY) * smoothstep(1., .55, vY);
        gl_FragColor = vec4(color * opacity * edge * ends, 1.); }`,
    transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
  });
  if (screen) {                     // screen blend: lightens what is behind without flattening it into a solid colour
    m.blending = THREE.CustomBlending; m.blendEquation = THREE.AddEquation; m.blendSrc = THREE.OneMinusDstColorFactor; m.blendDst = THREE.OneFactor;
  }
  return m;
}

// a soft pool of light painted on the ground under a light source: a radial glow, blended, no real light cost
function floorPool(parent, x, y, z, size, mat) {
  const m = new THREE.Mesh(G.pool, mat); m.rotation.x = -Math.PI / 2; m.position.set(x, y, z); m.scale.setScalar(size); m.renderOrder = 1; parent.add(m); return m;
}

// ---------- building blocks ----------
const BOX = new THREE.BoxGeometry(1, 1, 1);
function put(parent, geo, mat, x = 0, y = 0, z = 0, cast = false) {
  const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.castShadow = cast; m.receiveShadow = true; parent.add(m); return m;
}
function box(parent, mat, w, h, d, x, y, z, cast = false) { const m = put(parent, BOX, mat, x, y, z, cast); m.scale.set(w, h, d); return m; }
function sprite(map, { blend = THREE.AdditiveBlending, opacity = 1, color = 0xffffff, fog = true } = {}) {
  return new THREE.Sprite(new THREE.SpriteMaterial({ map, blending: blend, depthWrite: false, transparent: true, opacity, color, fog }));
}
function addGlint(parent, x, y, z, size = .5) {
  const s = sprite(tex.glint, { opacity: 0 }); s.position.set(x, y, z); s.scale.setScalar(size); parent.add(s);
  glints.push({ s, size, seed: Math.random() * 30, rate: rnd(.0016, .0034) });
}

function tongueTexture() {            // one lick of flame: a soft teardrop, white-hot at the root
  const c = document.createElement('canvas'); c.width = 64; c.height = 128; const g = c.getContext('2d');
  g.filter = 'blur(5px)';
  const gr = g.createLinearGradient(0, 118, 0, 8);
  gr.addColorStop(0, 'rgba(255,250,215,1)'); gr.addColorStop(.3, 'rgba(255,196,70,.95)'); gr.addColorStop(.65, 'rgba(255,110,24,.7)'); gr.addColorStop(1, 'rgba(210,40,0,0)');
  g.fillStyle = gr; g.beginPath(); g.moveTo(32, 8); g.bezierCurveTo(46, 44, 58, 76, 50, 100); g.bezierCurveTo(44, 120, 20, 120, 14, 100); g.bezierCurveTo(6, 76, 20, 44, 32, 8); g.fill();
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}
function woodTexture() {
  const c = document.createElement('canvas'); c.width = 64; c.height = 256; const g = c.getContext('2d');
  g.fillStyle = '#6b4424'; g.fillRect(0, 0, 64, 256);
  for (let i = 0; i < 60; i++) { g.strokeStyle = `rgba(${Math.random() < .5 ? '40,22,8' : '150,105,60'},${rnd(.15, .45)})`; g.lineWidth = rnd(.6, 2); const x = rnd(0, 64); g.beginPath(); g.moveTo(x, 0); g.bezierCurveTo(x + rnd(-5, 5), 80, x + rnd(-5, 5), 170, x + rnd(-3, 3), 256); g.stroke(); }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}
function ragTexture() {               // oil-soaked rag wrapped round the torch head, charred and glowing in the folds
  const c = document.createElement('canvas'); c.width = 128; c.height = 128; const g = c.getContext('2d');
  g.fillStyle = '#231509'; g.fillRect(0, 0, 128, 128);
  for (let i = 0; i < 9; i++) { g.strokeStyle = `rgba(${Math.random() < .5 ? '90,60,30' : '8,5,2'},.8)`; g.lineWidth = rnd(5, 11); const y = i * 15 + rnd(-3, 3); g.beginPath(); g.moveTo(-5, y); g.lineTo(133, y + rnd(14, 26)); g.stroke(); }
  for (let i = 0; i < 300; i++) { g.fillStyle = `rgba(0,0,0,${rnd(.1, .4)})`; g.fillRect(rnd(0, 128), rnd(0, 128), rnd(1, 4), rnd(1, 3)); }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; return t;
}

// A fire: a steady hot core, a soft halo, and tongues of flame that are born at the root, climb,
// sway and thin out. `size` is the flame height in the units of `grp`.
function addFlame(grp, y, size, light = null, base = 0) {
  const halo = sprite(tex.halo, { opacity: .32 }); halo.position.y = y + size * .3; halo.scale.setScalar(3.2 * size); grp.add(halo);
  const flame = sprite(tex.flame, { opacity: .85 }); flame.position.y = y + size * .22; flame.scale.set(.62 * size, .8 * size, 1); grp.add(flame);
  const tongues = [];
  for (let i = 0; i < 6; i++) { const s = sprite(tex.tongue, { opacity: 0 }); s.center.set(.5, .12); grp.add(s); tongues.push({ s, ph: Math.random(), rate: rnd(1.2, 2.1), seed: Math.random() * 9 }); }
  const rec = { flame, halo, light, base, seed: Math.random() * 10, sx: .62 * size, sy: .8 * size, tongues, y, size };
  flames.push(rec); return rec;
}


// The explorer's hand torch, in metres: turned ash handle with a leather grip, brass collar, and a
// head of oil-soaked rag bound with cord. Its grip point is the origin, so it can be put straight in his fist.
function makeHandTorch(intensity = 15) {
  const grp = new THREE.Group(), GRIP = .15;
  const lathe = (pts, mat, seg = 14) => { const m = new THREE.Mesh(new THREE.LatheGeometry(pts.map(p => new THREE.Vector2(p[0], p[1] - GRIP)), seg), mat); m.castShadow = true; grp.add(m); return m; };
  lathe([[0, -.012], [.017, -.008], [.021, .0], [.017, .012], [.0165, .08], [.0175, .22], [.019, .4], [.02, .44]], mats.wood);                 // handle with a pommel
  lathe([[.0185, .085], [.0205, .09], [.0205, .2], [.0185, .205]], mats.leather);                                                           // grip
  for (const y of [.1, .125, .15, .175]) lathe([[.0206, y], [.0218, y + .006], [.0206, y + .012]], mats.leatherDark, 10);                    // grip stitching bands
  lathe([[.0215, .425], [.027, .43], [.029, .445], [.026, .465], [.022, .468]], mats.brass);                                                // collar
  lathe([[.02, .455], [.036, .47], [.047, .51], [.05, .55], [.046, .59], [.034, .625], [.016, .64], [0, .643]], mats.rag, 16);               // rag head
  for (const [y, r] of [[.495, .046], [.535, .051], [.575, .049]]) { const t = new THREE.Mesh(new THREE.TorusGeometry(r, .0035, 6, 20), mats.cord); t.rotation.x = Math.PI / 2; t.rotation.y = rnd(-.15, .15); t.position.y = y - GRIP; grp.add(t); }
  const ember = new THREE.Mesh(new THREE.SphereGeometry(.03, 10, 8), new THREE.MeshBasicMaterial({ color: 0xff7a1c })); ember.scale.y = .5; ember.position.y = .63 - GRIP; grp.add(ember);
  // the fire stands upright in the world however he tilts the torch
  const fire = new THREE.Group(); fire.position.y = .6 - GRIP; grp.add(fire);
  const light = new THREE.PointLight(0xffc080, intensity, intensity > 20 ? 16 : 15, intensity > 20 ? 2 : 1.7); light.position.y = .2; fire.add(light);
  const rec = addFlame(fire, 0, .34, light, intensity);
  rec.upright = fire; grp.userData = { rec, fire };
  return grp;
}

// ---------- floor ----------
// Worn sandstone flags: slabs of uneven size and tone, dark joints, chipped corners, cracks and pits,
// with sand trodden into them. Returns the colour map and a matching height map for the relief.
function flagstoneTextures() {
  const S = 1024, mk = () => { const c = document.createElement('canvas'); c.width = c.height = S; return c; };
  const cc = mk(), hc = mk(), g = cc.getContext('2d'), hgt = hc.getContext('2d');
  g.fillStyle = '#231a10'; g.fillRect(0, 0, S, S); hgt.fillStyle = '#101010'; hgt.fillRect(0, 0, S, S);
  const tones = [[226, 186, 128], [214, 172, 114], [232, 196, 140], [206, 164, 108], [220, 180, 122]];
  const rows = [190, 240, 170, 220, 204]; let y = 0;
  for (const rh of rows) {
    const widths = []; let sum = 0;
    while (sum < S - 200) { const w = rnd(200, 430); widths.push(w); sum += w; }
    widths.push(S - sum);                                // the slabs of a row fill it exactly, so it tiles
    let x = rnd(0, 300);
    for (const w of widths) {
      const t = tones[(Math.random() * tones.length) | 0], v = rnd(-12, 12), lvl = (150 + rnd(-22, 22)) | 0;
      for (const sx of [x, x - S]) {                     // drawn twice so the pattern wraps across the edge
        if (sx + w < 0 || sx > S) continue;
        const gap = 5, px = sx + gap, py = y + gap, pw = w - gap * 2, ph = rh - gap * 2, rad = rnd(5, 12);
        const path = c => { c.beginPath(); c.roundRect(px, py, pw, ph, rad); };
        path(g); g.fillStyle = `rgb(${t[0] + v},${t[1] + v},${t[2] + v})`; g.fill();
        path(hgt); hgt.fillStyle = `rgb(${lvl},${lvl},${lvl})`; hgt.fill();
        g.save(); path(g); g.clip(); hgt.save(); path(hgt); hgt.clip();
        for (let i = 0; i < 5; i++) { const bx = px + rnd(0, pw), by = py + rnd(0, ph), r = rnd(20, 90), gr = g.createRadialGradient(bx, by, 1, bx, by, r); gr.addColorStop(0, `rgba(${Math.random() < .5 ? '60,42,22' : '230,205,160'},${rnd(.08, .2)})`); gr.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = gr; g.fillRect(bx - r, by - r, r * 2, r * 2); }
        for (let i = 0; i < 50; i++) { const bx = px + rnd(0, pw), by = py + rnd(0, ph), d = Math.random() < .5; g.fillStyle = d ? `rgba(30,20,8,${rnd(.1, .35)})` : `rgba(240,220,180,${rnd(.06, .2)})`; g.fillRect(bx, by, rnd(1, 4), rnd(1, 3)); if (d && Math.random() < .3) { hgt.fillStyle = 'rgba(0,0,0,.5)'; hgt.fillRect(bx, by, rnd(2, 5), rnd(2, 4)); } }
        // worn, rounded edges
        g.lineWidth = 9; g.strokeStyle = 'rgba(40,26,10,.28)'; path(g); g.stroke(); g.lineWidth = 3; g.strokeStyle = 'rgba(255,235,190,.12)'; g.beginPath(); g.moveTo(px + rad, py + 3); g.lineTo(px + pw - rad, py + 3); g.stroke();
        hgt.lineWidth = 12; hgt.strokeStyle = 'rgba(0,0,0,.35)'; path(hgt); hgt.stroke();
        if (Math.random() < .12) {                         // a crack
          let qx = px + rnd(20, pw - 20), qy = py; g.beginPath(); hgt.beginPath(); g.moveTo(qx, qy); hgt.moveTo(qx, qy);
          while (qy < py + ph) { qx += rnd(-22, 22); qy += rnd(14, 34); g.lineTo(qx, qy); hgt.lineTo(qx, qy); }
          g.lineWidth = 1.8; g.strokeStyle = 'rgba(24,14,4,.75)'; g.stroke(); hgt.lineWidth = 3; hgt.strokeStyle = 'rgba(0,0,0,.8)'; hgt.stroke();
        }
        if (Math.random() < .35) { const cx = Math.random() < .5 ? px : px + pw, cy = Math.random() < .5 ? py : py + ph, r = rnd(14, 34); for (const c of [g, hgt]) { c.fillStyle = c === g ? '#231a10' : '#101010'; c.beginPath(); c.arc(cx, cy, r, 0, 7); c.fill(); } }   // chipped corner
        g.restore(); hgt.restore();
      }
      x += w;
    }
    y += rh;
  }
  for (let i = 0; i < 26; i++) { const bx = rnd(0, S), by = rnd(0, S), r = rnd(40, 150), gr = g.createRadialGradient(bx, by, 1, bx, by, r); gr.addColorStop(0, 'rgba(206,176,122,.2)'); gr.addColorStop(1, 'rgba(206,176,122,0)'); g.fillStyle = gr; g.fillRect(bx - r, by - r, r * 2, r * 2); }   // sand
  const map = finish(cc), bump = finish(hc, 4); bump.colorSpace = THREE.NoColorSpace; return { map, bump };
}
// A patch of blown sand for the floor: an irregular soft-edged shape from noise, fine grain and faint wind ripples.
// Alpha carries the shape, so patches can lie over the slabs and fill their joints.
function sandPatchTexture(seed) {
  const S = 256, c = document.createElement('canvas'); c.width = c.height = S; const g = c.getContext('2d'), img = g.createImageData(S, S);
  const n = tileNoise(S, [[3, 1], [6, .55], [12, .3], [24, .15]]), rip = rnd(0, 6.28);
  for (let i = 0; i < S * S; i++) {
    const x = (i % S) / S - .5, y = Math.floor(i / S) / S - .5, r = Math.hypot(x, y) * 2;
    const shape = THREE.MathUtils.smoothstep(n[i] * 1.1 - r * .9 + .1, .05, .35);                     // blobby edge
    const ripple = .5 + .5 * Math.sin((x * Math.cos(rip) + y * Math.sin(rip)) * 90 + n[i] * 6);
    const k = .88 + .1 * ripple + .12 * (n[(i * 7) % (S * S)] - .5);
    img.data[i * 4] = 236 * k; img.data[i * 4 + 1] = 204 * k; img.data[i * 4 + 2] = 150 * k; img.data[i * 4 + 3] = shape * 255;   // paler than the slabs, so drifts read
  }
  g.putImageData(img, 0, 0); const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}
function sandTexture() {                              // drifted sand along the foot of a wall: thick at one edge, thinning to nothing
  const c = document.createElement('canvas'); c.width = 256; c.height = 512; const g = c.getContext('2d');
  for (let i = 0; i < 260; i++) { const y = rnd(0, 512), x = rnd(-10, 60 + 110 * Math.pow(Math.random(), 3)), r = rnd(18, 60), gr = g.createRadialGradient(x, y, 1, x, y, r); gr.addColorStop(0, `rgba(${200 + rnd(-14, 14) | 0},${170 + rnd(-12, 12) | 0},${118 + rnd(-10, 10) | 0},.5)`); gr.addColorStop(1, 'rgba(205,175,120,0)'); g.fillStyle = gr; g.fillRect(x - r, y - r, r * 2, r * 2); }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.wrapT = THREE.RepeatWrapping; return t;
}

// ---------- props ----------
function potteryTexture(base, band, line) {           // a painted jar: banded shoulder, zigzag, petals round the foot
  const c = document.createElement('canvas'); c.width = 512; c.height = 256; const g = c.getContext('2d');
  g.fillStyle = base; g.fillRect(0, 0, 512, 256);
  for (let i = 0; i < 1400; i++) { g.fillStyle = `rgba(${Math.random() < .5 ? '0,0,0' : '255,235,200'},${rnd(.04, .14)})`; g.fillRect(rnd(0, 512), rnd(0, 256), rnd(1, 5), rnd(1, 3)); }
  const V = v => 256 - v * 256;                        // v = 0 at the foot, 1 at the lip
  g.fillStyle = band; g.fillRect(0, V(.80), 512, 14); g.fillRect(0, V(.60), 512, 8); g.fillRect(0, V(.97), 512, 10);
  g.strokeStyle = line; g.lineWidth = 4; g.beginPath(); for (let x = 0; x <= 512; x += 32) { g.lineTo(x, V(.72)); g.lineTo(x + 16, V(.64)); } g.stroke();
  for (let x = 0; x < 512; x += 64) { g.fillStyle = band; g.beginPath(); g.moveTo(x + 6, V(.08)); g.quadraticCurveTo(x + 32, V(.42), x + 58, V(.08)); g.fill(); g.fillStyle = line; g.beginPath(); g.moveTo(x + 20, V(.08)); g.quadraticCurveTo(x + 32, V(.3), x + 44, V(.08)); g.fill(); }
  for (let i = 0; i < 30; i++) { const x = rnd(0, 512), y = rnd(0, 256), r = rnd(8, 30), gr = g.createRadialGradient(x, y, 1, x, y, r); gr.addColorStop(0, 'rgba(30,18,8,.3)'); gr.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = gr; g.fillRect(x - r, y - r, r * 2, r * 2); }
  return finish(c, 4);
}
function plankTexture() {                             // old boards with nail heads, for the chests
  const c = document.createElement('canvas'); c.width = c.height = 256; const g = c.getContext('2d');
  for (let i = 0; i < 4; i++) {
    const y = i * 64, v = rnd(-14, 14); g.fillStyle = `rgb(${96 + v},${60 + v},${30 + v * .6})`; g.fillRect(0, y, 256, 62); g.fillStyle = '#1c0f05'; g.fillRect(0, y + 62, 256, 2);
    for (let k = 0; k < 22; k++) { g.strokeStyle = `rgba(${Math.random() < .5 ? '40,22,8' : '160,110,60'},${rnd(.15, .4)})`; g.lineWidth = rnd(.6, 2); const yy = y + rnd(3, 58); g.beginPath(); g.moveTo(0, yy); g.bezierCurveTo(80, yy + rnd(-4, 4), 170, yy + rnd(-4, 4), 256, yy + rnd(-3, 3)); g.stroke(); }
    for (const x of [14, 242]) { g.fillStyle = '#2a2420'; g.beginPath(); g.arc(x, y + 31, 4, 0, 7); g.fill(); }
  }
  return finish(c, 4);
}
function coffinTexture() {                            // a painted and gilded mummy case: feathered wings, bands of text, striped headcloth
  const W = 512, H = 1024, c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d');
  const GOLD = '#e2b23a', BLUE = '#2552b8', RED = '#c03a1c', TEAL = '#22b3a8', V = v => H - v * H;
  g.fillStyle = GOLD; g.fillRect(0, 0, W, H);
  for (let v = .82; v < 1; v += .022) { g.fillStyle = BLUE; g.fillRect(0, V(v + .011), W, H * .011); }                    // headcloth
  for (let k = 0; k < 5; k++) { g.fillStyle = [BLUE, RED, TEAL, BLUE, RED][k]; g.fillRect(0, V(.80 - k * .016), W, H * .011); }   // collar
  for (let row = 0; row < 9; row++) for (let x = (row % 2) * 16; x < W; x += 32) {                                           // feathers
    const y = V(.70 - row * .035); g.fillStyle = [BLUE, TEAL, RED][row % 3]; g.beginPath(); g.moveTo(x, y); g.quadraticCurveTo(x + 16, y + 44, x + 32, y); g.fill();
    g.fillStyle = GOLD; g.beginPath(); g.moveTo(x + 9, y); g.quadraticCurveTo(x + 16, y + 26, x + 23, y); g.fill();
  }
  for (const v of [.36, .24, .12]) { g.fillStyle = BLUE; g.fillRect(0, V(v), W, 8); g.fillRect(0, V(v - .05), W, 8); for (let x = 12; x < W; x += 34) glyph(g, x, V(v - .025), 26, '#2a1a08'); }   // bands of text
  g.fillStyle = RED; g.fillRect(0, V(.05), W, H * .05);
  for (let i = 0; i < 2600; i++) { g.fillStyle = `rgba(${Math.random() < .6 ? '30,18,6' : '255,240,200'},${rnd(.05, .2)})`; g.fillRect(rnd(0, W), rnd(0, H), rnd(1, 5), rnd(1, 3)); }
  return finish(c, 4);
}
// A hoard: hundreds of coins heaped on a mound and spilling out across the floor, some in little stacks.
// The mound underneath is dark, so the gaps between coins read as shadow. The coins are one instanced mesh
// per hoard, each coin tilted its own way and in its own shade of gold, a few of them tarnished.
const COIN_TONES = [0xffe08a, 0xffd36a, 0xf7c95c, 0xf0bd4c, 0xe6b24a, 0xffe9a6].map(c => new THREE.Color(c)), TARNISH = new THREE.Color(0xa88a4e);
const UP = new THREE.Vector3(0, 1, 0), QA = new THREE.Quaternion(), QB = new THREE.Quaternion(), MX = new THREE.Matrix4(), SC = new THREE.Vector3(1, 1, 1), PV = new THREE.Vector3(), NV = new THREE.Vector3(), AX = new THREE.Vector3();
function makeHeap(r, parent, x, z, { spill: spills = true } = {}) {
  const g = new THREE.Group(); g.position.set(x, 0, z);
  // two mounds: the main heap and a smaller slump against it (centre, radius, height)
  const mounds = [[0, 0, r, r * .6], [r * .7, r * .3, r * .55, r * .3]];
  for (const [mx, mz, mr, mh] of mounds) { const m = put(g, G.heap, mats.heapCore, mx, 0, mz, mx === 0); m.scale.set(mr * .97, mh * .94, mr * .97); }
  const onMound = Math.round(50 + 290 * r * r), spill = spills ? Math.round(14 + 40 * r) : 0, stacks = spills ? 1 + Math.round(r * 3) : 0;
  const coins = new THREE.InstancedMesh(G.coin, mats.coinPile, onMound + spill + stacks * 6);
  coins.receiveShadow = true; let n = 0;          // the mound under them casts the heap's shadow; the coins themselves need not
  const add = (px, py, pz, nx, ny, nz, tilt) => {
    NV.set(nx, ny, nz).normalize(); QA.setFromUnitVectors(UP, NV);
    AX.set(rnd(-1, 1), 0, rnd(-1, 1)).normalize(); QB.setFromAxisAngle(AX, rnd(0, tilt)); QA.premultiply(QB);
    QB.setFromAxisAngle(NV, rnd(0, 6.28)); QA.premultiply(QB);
    coins.setMatrixAt(n, MX.compose(PV.set(px, py, pz), QA, SC));
    coins.setColorAt(n, Math.random() < .07 ? TARNISH : COIN_TONES[(Math.random() * COIN_TONES.length) | 0]); n++;
  };
  for (let i = 0; i < onMound; i++) {           // the heap itself, coins lying along its slope
    const [mx, mz, mr, mh] = mounds[Math.random() < .78 ? 0 : 1], a = rnd(0, 6.28), d = mr * Math.sqrt(Math.random()) * .98;
    const lx = Math.cos(a) * d, lz = Math.sin(a) * d, y = mh * Math.sqrt(Math.max(0, 1 - (d / mr) ** 2));
    add(mx + lx, y + rnd(-.004, .012), mz + lz, lx / (mr * mr), y / (mh * mh), lz / (mr * mr), .7);
  }
  for (let i = 0; i < spill; i++) {             // the spill round the foot of the heap
    const a = rnd(0, 6.28), d = r * (1 + Math.pow(Math.random(), 1.6) * .9);
    add(Math.cos(a) * d, .013 + rnd(0, .004), Math.sin(a) * d, rnd(-.15, .15), 1, rnd(-.15, .15), .25);
  }
  for (let k = 0; k < stacks; k++) {            // a few neat stacks someone counted out and left
    const a = rnd(0, 6.28), d = r * rnd(1.05, 1.5), sx = Math.cos(a) * d, sz = Math.sin(a) * d, h = 3 + ((Math.random() * 4) | 0);
    for (let j = 0; j < h; j++) add(sx + rnd(-.008, .008), .013 + j * .026, sz + rnd(-.008, .008), rnd(-.03, .03), 1, rnd(-.03, .03), .04);
  }
  coins.count = n; coins.instanceMatrix.needsUpdate = true; if (coins.instanceColor) coins.instanceColor.needsUpdate = true;
  coins.computeBoundingSphere(); g.add(coins);
  if (r > .42) {                    // the bigger hoards have a lotus cup and a few cut stones in them
    const cup = put(g, G.goblet, mats.gold, -r * .35, r * .5, r * .2, true); cup.scale.setScalar(.9 + r * .5); cup.rotation.set(.5, 0, .4);
    for (let i = 0; i < 5; i++) { const a = rnd(0, 6.28), d = r * rnd(.2, .7), gem = put(g, G.gem, mats.gems[i % mats.gems.length], Math.cos(a) * d, r * .6 * Math.sqrt(1 - (d / r) ** 2) + .02, Math.sin(a) * d); gem.rotation.set(rnd(0, 3), rnd(0, 3), 0); }
  }
  if (spills) { const glow = sprite(tex.goldGlow, { opacity: .1 }); glow.position.y = r * .6; glow.scale.setScalar(r * 4); g.add(glow);
    addGlint(g, rnd(-.2, .2) * r, r * .66, rnd(-.2, .2) * r, .55 + r * .4);
    addGlint(g, r * .6, r * .3, r * .3, .4 + r * .3); }
  parent.add(g); return g;
}
// What the gold reflects: a warm, dark room with a few torches in it. Metals without something to mirror
// look like flat orange paint; with this they get bright glints and dark edges, like real gold.
let environmentTarget;
// Three installs fresh GPU caches on contextrestored. Detach target dispose
// listeners while the old context still owns them, before a resize can call
// them against the new context. Keep the passes, CPU textures and shared
// materials. Three allocates their backing stores again on the next draw.
function releaseLostTargets() {
  environmentTarget?.dispose();
  environmentTarget = null;
  if (composer) {
    composer.renderTarget1.dispose();
    composer.renderTarget2.dispose();
    bloom.renderTargetBright.dispose();
    for (const target of bloom.renderTargetsHorizontal) target.dispose();
    for (const target of bloom.renderTargetsVertical) target.dispose();
  }
  key?.shadow.map?.dispose();
}
function torchlitEnvironment() {
  const env = new THREE.Scene(); env.background = new THREE.Color(0x1a0d06);
  const blob = (x, y, z, s, r, g, b) => { const m = new THREE.Mesh(new THREE.SphereGeometry(s, 12, 8), new THREE.MeshBasicMaterial({ color: new THREE.Color(r, g, b) })); m.position.set(x, y, z); env.add(m); };
  for (const [x, y, z] of [[4, 2, -3], [-4, 2.4, -2], [3, 1.6, 4], [-3.5, 1.8, 4], [0, 3, -5]]) blob(x, y, z, .55, 9, 4.8, 1.6);      // torches
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(40, 40), new THREE.MeshBasicMaterial({ color: new THREE.Color(.42, .24, .1) })); floor.rotation.x = -Math.PI / 2; floor.position.y = -1.5; env.add(floor);
  const wall = new THREE.Mesh(new THREE.CylinderGeometry(9, 9, 6, 24, 1, true), new THREE.MeshBasicMaterial({ color: new THREE.Color(.34, .19, .08), side: THREE.BackSide })); env.add(wall);
  const pm = new THREE.PMREMGenerator(renderer);
  environmentTarget?.dispose();
  environmentTarget = pm.fromScene(env, .03);
  pm.dispose();
  env.children.forEach(m => { m.geometry.dispose(); m.material.dispose(); });
  return environmentTarget.texture;
}

// An upright mummy case on a low base: rounded, shouldered body, painted and gilded, with a gold
// face, crossed arms and the crook and flail.
// A stylised mummy case: a glossy lacquered body painted with wings and bands of text, a smooth gold mask with
// big kohl-lined eyes, a striped lapis-and-gold headcloth with lappets, a cobra at the brow, a broad jewelled
// collar, and the arms crossed over the chest holding the crook and flail. Built facing +z on a low plinth.
// "Sarcophagus, 21st Dyn. Chest E.05884" by the Royal Museums of Art and History (Sketchfab, CC BY 4.0 —
// art/3d/sarcophagus/CREDITS.txt): an open, empty coffin trough painted all round with scenes and text. Normalised on load to lie along z, SARC.L long, base at 0.
const SARC = { src: null, L: 2.4, LEAN: .1 };
function makeSarcophagus() {
  if (SARC.src) {
    const g = new THREE.Group();
    // stood on end, open side out, its head leaning back against the wall. Built facing +z, the wall behind at z < 0
    // turned end for end first (head up), then stood up: Euler XYZ applies the y turn before the x stand-up
    const c = SARC.src.clone(true); c.rotation.set(Math.PI / 2 - SARC.LEAN, Math.PI, 0); g.add(c);
    const b = new THREE.Box3().setFromObject(c); c.position.set(-(b.min.x + b.max.x) / 2, .06 - b.min.y, -.28 - b.min.z);
    box(g, mats.pillar, .9, .06, .9, 0, .03, (-.28 + (-.28 + b.max.z - b.min.z)) / 2 + .1, true);
    return g;
  }
  const g = new THREE.Group();
  box(g, mats.pillar, 1.2, .26, .9, 0, .13, 0, true); box(g, mats.gold, 1.24, .04, .94, 0, .26, 0);
  const c = new THREE.Group(); c.position.y = .27; c.rotation.x = -.08; g.add(c);
  const body = put(c, G.coffin, mats.coffin, 0, 0, 0, true); body.scale.set(1, 1, .62); body.rotation.y = Math.PI;
  // headcloth behind the face, lappets falling to the chest, gold brow band, cobra
  const hood = put(c, G.ballHi, mats.nemes, 0, 2.55, .05, true); hood.scale.set(.27, .27, .2);
  for (const sx of [-1, 1]) { const l = box(c, mats.nemes, .13, .44, .06, sx * .23, 2.2, .2, true); l.rotation.z = sx * .06; }
  const band = put(c, G.ballHi, mats.goldSmooth, 0, 2.66, .14); band.scale.set(.25, .05, .17);
  const cobra = put(c, G.cobra, mats.goldSmooth, 0, 2.72, .3); cobra.rotation.x = .35; cobra.scale.setScalar(1.6);
  // the gold mask
  const face = put(c, G.ballHi, mats.goldSmooth, 0, 2.5, .19, true); face.scale.set(.19, .23, .14);
  const nose = put(c, G.ballHi, mats.goldSmooth, 0, 2.48, .325); nose.scale.set(.02, .045, .02);
  for (const sx of [-1, 1]) {
    const white = put(c, G.ballHi, mats.eyeWhite, sx * .075, 2.55, .305); white.scale.set(.05, .028, .012);
    const pupil = put(c, G.ballHi, mats.dark, sx * .072, 2.552, .315); pupil.scale.set(.019, .019, .008);
    const kohl = box(c, mats.dark, .1, .012, .012, sx * .095, 2.565, .31); kohl.rotation.z = sx * -.08;   // the painted line running out to the temple
    const brow = box(c, mats.dark, .1, .011, .012, sx * .08, 2.63, .295); brow.rotation.z = -sx * .14;   // a high arch, down to the temple
  }
  box(c, mats.lips, .06, .014, .012, 0, 2.39, .315);
  const beard = put(c, G.beard, mats.nemes, 0, 2.22, .3); beard.scale.setScalar(1.5); beard.rotation.x = .2;
  // broad collar: rings of lapis, gold, turquoise and carnelian hanging from the neck
  [[.16, mats.goldSmooth], [.22, mats.lapis], [.28, mats.goldSmooth], [.34, mats.turq], [.4, mats.carnelian]].forEach(([r, m], i) => {
    const ring = put(c, new THREE.TorusGeometry(r, .03, 8, 36, Math.PI), m, 0, 2.27, .2 + i * .012); ring.rotation.z = Math.PI; ring.scale.set(1, .8, 1);
  });
  // arms crossed on the chest, crook and flail
  // fists on the chest, each holding a short sceptre that rises to the shoulder: the crook on one side, the flail on the other
  for (const sx of [-1, 1]) {
    const arm = put(c, G.armCap, mats.goldSmooth, sx * .1, 1.83 + sx * .02, .3, true); arm.rotation.z = sx * 1.05;
    const fx = -sx * .12, fist = put(c, G.ballHi, mats.goldSmooth, fx, 1.95, .34); fist.scale.setScalar(.06);
    const rod = put(c, G.rod, mats.lapisGold, fx - sx * .05, 2.06, .36); rod.rotation.z = sx * .42; rod.scale.set(1.5, .45, 1.5);
    if (sx < 0) { const crook = put(c, new THREE.TorusGeometry(.04, .013, 6, 16, Math.PI * 1.25), mats.goldSmooth, fx + .085, 2.19, .36); crook.rotation.z = -.2; }
    else for (let k = 0; k < 3; k++) { const f = put(c, G.rod, mats.lapisGold, fx - .1 + k * .025, 2.2, .36); f.scale.set(1, .2, 1); f.rotation.z = -.3 + k * .2; }
  }
  return g;
}
// A chest from a royal tomb: ebony frame on four short legs, gilded edges, faience-blue panels with
// ankh, djed and was in gold, two knobs for the sealing cord, the lid thrown back and the gold heaped inside.
function chestTexture() {                            // black marble veined in gold, a gold frame and studs
  const W = 512, H = 256, src = marbleCanvas(), c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d');
  g.drawImage(src, 0, 200, 512, 256, 0, 0, W, H);
  g.strokeStyle = GOLD_LEAF; g.lineWidth = 12; g.strokeRect(8, 8, W - 16, H - 16); g.lineWidth = 3; g.strokeRect(26, 26, W - 52, H - 52);
  for (const [x, y] of [[26, 26], [W - 26, 26], [26, H - 26], [W - 26, H - 26], [W / 2, 26], [W / 2, H - 26]]) disc(g, x, y, 7, GOLD_LEAF);
  return c;
}
// "Chest_11MB" by Mehdi Shahsavan (Sketchfab, CC BY 4.0 — art/3d/chest/CREDITS.txt): one open chest with its lid
// thrown back and one closed, both laid flat, centred and scaled to CHEST.W wide when loaded.
const CHEST = { open: null, closed: null, W: 1.05, top: .5 };
function chestFrom(node) {                                   // bake the model's nested transforms into one standing, centred group
  node.updateWorldMatrix(true, true);
  const c = node.clone(true); c.matrixAutoUpdate = true; node.matrixWorld.decompose(c.position, c.quaternion, c.scale);
  const g = new THREE.Group(); g.add(c); let b = new THREE.Box3().setFromObject(g);
  const size = b.getSize(new THREE.Vector3()), k = CHEST.W / Math.max(size.x, size.z); c.scale.multiplyScalar(k); c.position.multiplyScalar(k);
  b = new THREE.Box3().setFromObject(g); const ctr = b.getCenter(new THREE.Vector3()); c.position.x -= ctr.x; c.position.z -= ctr.z; c.position.y -= b.min.y;
  g.traverse(o => { if (o.isMesh) { o.castShadow = o.receiveShadow = true; } });
  return g;
}
// Only replace a kit before it enters view, never in a visible room.
function upgradeKit(k) {
  const data = k.userData;
  // Room 2 is behind the second doorway at the entrance.
  if (k.visible && k.parent && (room || runTween || k.parent.position.z > -2 * ROOM)) return;
  if (data.chests && CHEST.open) {
    const { open, closed, coins } = data.chests;
    const a = CHEST.open.clone(true), b = CHEST.closed.clone(true);
    a.position.copy(open.position); a.rotation.y = Math.PI - .55;
    b.position.copy(closed.position); b.rotation.y = 1.3;
    for (const pile of coins) { a.add(pile); pile.position.y = CHEST.top - .1; pile.updateMatrix(); }
    k.remove(open, closed); k.add(a, b);
    delete data.chests;
  }
  if (data.coffins && SARC.src) {
    for (const [s, old] of data.coffins) {
      const sc = makeSarcophagus();
      sc.position.set(s * (COL_X - .53 - .28), 0, -9.2); sc.rotation.y = -s * Math.PI / 2;
      k.remove(old); k.add(sc);
    }
    delete data.coffins;
  }
}
function makeLegacyChest() {
  const g = new THREE.Group(), LEG = .12;
  for (const x of [-1, 1]) for (const z of [-1, 1]) box(g, mats.ebony, .07, LEG, .07, x * .43, LEG / 2, z * .27, true);
  box(g, mats.chest, .95, .46, .62, 0, LEG + .23, 0, true);
  for (const y of [LEG + .01, LEG + .45]) box(g, mats.gold, .98, .035, .65, 0, y, 0);
  for (const s of [-1, 1]) for (const z of [-1, 1]) box(g, mats.gold, .035, .46, .035, s * .47, LEG + .23, z * .305);
  const hinge = new THREE.Group(); hinge.position.set(0, LEG + .47, -.31); hinge.rotation.x = -1.95; g.add(hinge);
  box(hinge, mats.chest, .97, .05, .64, 0, .025, .32, true); box(hinge, mats.gold, 1.0, .02, .67, 0, .005, .32);
  box(hinge, mats.ebony, .85, .06, .5, 0, .07, .32, true);                                                           // the raised panel of the lid
  const kn = put(hinge, G.ball, mats.gold, 0, .07, .62); kn.scale.set(.035, .03, .035);
  const knob = put(g, G.ball, mats.gold, 0, LEG + .33, .325); knob.scale.set(.04, .04, .03);
  return g;
}
// A painted jar with a foot, a full belly, a narrow neck, a rolled lip and two lug handles.
// a texture's colours made richer: saturation up, a little contrast and brightness
function vivid(t, sat = 1.9, con = 1.14, lift = 1.06, cool = true) {
  if (!t || !t.image) return t;
  const img = t.image, c = document.createElement('canvas'); c.width = img.width; c.height = img.height; const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(img, 0, 0);
  const d = g.getImageData(0, 0, c.width, c.height), p = d.data;
  for (let i = 0; i < p.length; i += 4) {
    const r = p[i], gg = p[i + 1], b = p[i + 2], l = .299 * r + .587 * gg + .114 * b;
    for (let k = 0; k < 3; k++) p[i + k] = Math.max(0, Math.min(255, ((l + (p[i + k] - l) * sat) - 128) * con + 128) * lift);
    if (cool && b > r - 12) { const w = Math.min(1, (b - r + 12) / 40); p[i] *= 1 - .45 * w; p[i + 1] = Math.min(255, p[i + 1] * (1 + .25 * w)); p[i + 2] = Math.min(255, p[i + 2] * (1 + .5 * w)); }   // greys and blues to turquoise
  }
  g.putImageData(d, 0, 0);
  const o = new THREE.CanvasTexture(c); o.flipY = t.flipY; o.colorSpace = t.colorSpace; o.wrapS = t.wrapS; o.wrapT = t.wrapT; o.anisotropy = 4; return o;
}
// Painted vases: "Egyptian pottery" by Kristiyan Marinov (Sketchfab, CC BY 4.0 — art/3d/pottery/CREDITS.txt), four
// pieces standing on the ground at the origin. They keep their sizes relative to one another: the tallest is
// POTS.H at scale 1, about the height of the jars they replace. Without the file, jars are built in code.
const POTS = { list: [], H: 1.2, k: 1 };
function makeUrn(scale = 1, mat = mats.clay) {
  const g = new THREE.Group();
  if (POTS.list.length) {
    const v = POTS.list[(Math.random() * POTS.list.length) | 0].clone(); v.scale.setScalar(POTS.k); g.add(v);
    g.scale.setScalar(scale); g.rotation.y = rnd(0, 6); return g;
  }
  put(g, G.urn, mat, 0, 0, 0, true);
  for (const s of [-1, 1]) { const hd = put(g, G.lug, mat, s * .29, .84, 0, true); hd.rotation.z = -s * (Math.PI / 2 - .5); }
  g.scale.setScalar(scale); g.rotation.y = rnd(0, 6);
  return g;
}
function wallBitGeo(u0, v0) {                         // a jagged piece broken out of a painted wall, keeping its picture
  const s = new THREE.Shape(), n = 9, pts = [];
  for (let i = 0; i < n; i++) { const a = i / n * Math.PI * 2, r = rnd(.6, 1); pts.push([u0 + Math.cos(a) * .085 * r, v0 + Math.sin(a) * .17 * r]); }
  s.moveTo(pts[0][0], pts[0][1]); for (let i = 1; i < n; i++) s.lineTo(pts[i][0], pts[i][1]); s.closePath();
  const g = new THREE.ExtrudeGeometry(s, { depth: .22, bevelEnabled: false }); g.translate(-u0, -v0, -.11); return g;
}
function rockGeo(seed) {                              // a rounded, lumpy boulder: smooth shading, no facets
  let geo = new THREE.IcosahedronGeometry(1, 3); geo.deleteAttribute('normal'); geo.deleteAttribute('uv'); geo = mergeVertices(geo);
  const p = geo.attributes.position, v = new THREE.Vector3(), uv = new Float32Array(p.count * 2);
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    const n = 1 + .22 * Math.sin(v.x * 3.1 + seed) * Math.cos(v.y * 2.7 + seed * 2) + .14 * Math.sin(v.z * 5.3 + seed * 3) + .05 * Math.sin(v.x * 9 + v.z * 7 + seed);
    uv[i * 2] = Math.atan2(v.x, v.z) / 6.283 + .5; uv[i * 2 + 1] = v.y * .5 + .5;
    p.setXYZ(i, v.x * n, v.y * n * .8, v.z * n);
  }
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2)); geo.computeVertexNormals(); return geo;
}
// A column of the ruin: painted drum on a base. `broken` leaves a jagged stump; otherwise it carries a
// spreading papyrus capital.
// The papyrus column: eight papyrus stems bound into one shaft that swells above a narrow foot, tied with
// gold bands under a closed-bud capital painted with sepals, and topped by a square abacus. Every turned part
// is a lathe with the eight stems pressed into it, so it reads round and carved, not as a box or a tube.
const lathe = (pts, segs) => new THREE.LatheGeometry(pts.map(([r, y]) => new THREE.Vector2(r, y)), segs);
function lobed(geo, lobes = 8, depth = .07) {
  const p = geo.attributes.position, v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) { v.fromBufferAttribute(p, i); const k = 1 - depth + depth * Math.pow(Math.abs(Math.cos(Math.atan2(v.x, v.z) * lobes / 2)), .5); p.setXYZ(i, v.x * k, v.y, v.z * k); }
  geo.computeVertexNormals(); return geo;
}
const PAP = { BASE: .16, CAP: .9, ABACUS: .2 };      // heights of the parts that are not the shaft
function makePapyrus(shaftH, broken = false) {
  const g = new THREE.Group(), top = PAP.BASE + shaftH;
  put(g, G.papBase, mats.pillarGold, 0, 0, 0, true);
  const shaft = put(g, G.marbleShaft, mats.marble, 0, PAP.BASE, 0, true); shaft.scale.y = shaftH;
  if (broken) { const r = put(g, G.rocks[1], mats.rock, 0, top, 0, true); r.scale.set(.42, .22, .42); return g; }
  for (const f of [.12, .87, .91, .95]) { const b = put(g, G.papBand, mats.pillarGold, 0, PAP.BASE + shaftH * f, 0); b.rotation.x = Math.PI / 2; }   // gold rings at foot and head
  put(g, G.papCap, mats.capital, 0, top, 0, true);
  box(g, mats.pillar, .8, PAP.ABACUS, .8, 0, top + PAP.CAP + PAP.ABACUS / 2, 0, true);
  return g;
}
function makeColumn(height, broken) { return makePapyrus(height, broken); }
// A drum that has broken out of a column: the shaft weathered and a little uneven, both ends snapped off into
// jagged, stepped breaks with a chipped rim, so it reads as heavy stone rather than a smooth tube.
function brokenDrumGeo() {
  const prof = [[0, -1.5], [.12, -1.5], [.24, -1.5], [.36, -1.5], [.44, -1.5], [.47, -1.42], [.49, -1.2], [.5, -.6], [.495, 0], [.485, .6], [.47, 1.2], [.45, 1.42], [.42, 1.5], [.3, 1.5], [.18, 1.5], [.06, 1.5], [0, 1.5]];
  const geo = lobed(lathe(prof, 48), 8, .05), p = geo.attributes.position, v = new THREE.Vector3(), seed = rnd(0, 9);
  const noise = (a, r, k) => Math.sin(a * 3 + seed + k) * .5 + Math.sin(a * 7.3 + seed * 2 + k) * .3 + Math.sin(r * 9 + a * 2 + k) * .25;
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i); const a = Math.atan2(v.x, v.z), r = Math.hypot(v.x, v.z), end = Math.abs(v.y) > 1.35 ? Math.sign(v.y) : 0;
    if (end) { v.y += end * (noise(a, r, end * 4) * .16 - .05); const chip = Math.max(0, noise(a * 2, 0, end * 9)) * .06; if (r > .38) { v.x *= 1 - chip; v.z *= 1 - chip; } }
    else { const w = 1 + noise(a * 1.7, v.y, 2) * .012 + Math.sin(v.y * 6 + a * 4) * .006; v.x *= w; v.z *= w; }   // weathered, a little uneven
    p.setXYZ(i, v.x, v.y, v.z);
  }
  geo.computeVertexNormals(); return geo;
}
// ---------- pharaoh statue ----------
// A real human figure (art/3d/explorer/StatueBody.web.glb) is posed seated with a clip from the animation
// library, the pose is frozen into plain geometry once, and every statue is that geometry in stone,
// dressed with the striped royal headcloth, cobra, false beard, broad collar and kilt, on a throne.
// Everything he wears is placed by measuring the frozen figure with rays, so nothing floats off him.
const STATUE = { parts: [], at: {} };
const RAY = new THREE.Raycaster();
// first point of `mesh` hit by a ray (the mesh must have an identity transform)
function hit(mesh, ox, oy, oz, dx, dy, dz) { RAY.set(new THREE.Vector3(ox, oy, oz), new THREE.Vector3(dx, dy, dz).normalize()); const h = RAY.intersectObject(mesh, false)[0]; return h ? h.point : null; }
// a band of quads between two polylines (u runs across the band, v along it)
function bandGeo(A, B, closed = false) {
  const n = A.length, pos = [], uv = [], idx = []; let len = 0;
  for (let i = 0; i < n; i++) { if (i) len += A[i].distanceTo(A[i - 1]); pos.push(A[i].x, A[i].y, A[i].z, B[i].x, B[i].y, B[i].z); uv.push(0, len * 9, 1, len * 9); }
  for (let i = 0; i < n - 1; i++) idx.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2);
  if (closed) { const i = n - 1; idx.push(i * 2, i * 2 + 1, 0, i * 2 + 1, 1, 0); }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx); g.computeVertexNormals(); return g;
}
function prepareStatue(body, clip) {
  const root = body.scene, bone = n => root.getObjectByName(n), V3 = (x, y, z) => new THREE.Vector3(x, y, z);
  const wp = n => { root.updateMatrixWorld(true); return bone(n).getWorldPosition(V3()); };
  const wq = o => o.getWorldQuaternion(new THREE.Quaternion());
  root.updateMatrixWorld(true);
  const headRest = wq(bone('Head')), clavRest = { l: wq(bone('clavicle_l')), r: wq(bone('clavicle_r')) };
  if (clip) { const mx = new THREE.AnimationMixer(root); mx.clipAction(clip).play(); mx.setTime(.02); }
  // The library's sitting pose is a relaxed living man. It is only the starting point: every limb is
  // then turned to the rigid, symmetrical pose of a carved king.
  const turnWorld = (b, q) => { root.updateMatrixWorld(true); b.quaternion.copy(wq(b.parent).invert().multiply(q).multiply(wq(b))); };
  const aim = (name, child, dir) => { const b = bone(name); if (!b || !bone(child)) return; const from = wp(child).sub(wp(name)).normalize(); turnWorld(b, new THREE.Quaternion().setFromUnitVectors(from, dir.clone().normalize())); };
  const UP = V3(0, 1, 0);
  aim('pelvis', 'spine_01', UP); aim('spine_01', 'spine_02', UP); aim('spine_02', 'spine_03', UP); aim('spine_03', 'neck_01', UP); aim('neck_01', 'Head', UP);
  root.updateMatrixWorld(true); bone('Head').quaternion.copy(wq(bone('Head').parent).invert().multiply(headRest));     // face dead ahead
  const sides = ['l', 'r'].map(s => ({ s, sx: Math.sign(wp('thigh_' + s).x) || 1 }));
  for (const { s, sx } of sides) {
    aim('thigh_' + s, 'calf_' + s, V3(0, -.02, 1)); aim('calf_' + s, 'foot_' + s, V3(0, -1, .02)); aim('foot_' + s, 'ball_' + s, V3(0, -.3, 1));
    root.updateMatrixWorld(true); bone('clavicle_' + s).quaternion.copy(wq(bone('clavicle_' + s).parent).invert().multiply(clavRest[s]));
    aim('upperarm_' + s, 'lowerarm_' + s, V3(sx, 0, 0)); aim('lowerarm_' + s, 'hand_' + s, V3(sx, 0, 0));   // arms out of the way for measuring
  }
  const bake = () => {
    const out = []; root.updateMatrixWorld(true);
    root.traverse(o => {
      if (!o.isSkinnedMesh) return;
      o.skeleton.update();
      const src = o.geometry, pos = src.attributes.position, arr = new Float32Array(pos.count * 3), v = V3();
      for (let i = 0; i < pos.count; i++) { v.fromBufferAttribute(pos, i); o.applyBoneTransform(i, v); v.applyMatrix4(o.matrixWorld); arr[i * 3] = v.x; arr[i * 3 + 1] = v.y; arr[i * 3 + 2] = v.z; }
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(arr, 3));
      if (src.attributes.uv) g.setAttribute('uv', src.attributes.uv);
      g.setIndex(src.index); g.computeVertexNormals();
      out.push({ geo: g, eyes: pos.count < 2000 });
    });
    return out;
  };
  const probeMat = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
  let probe = new THREE.Mesh(bake().find(p => !p.eyes).geo, probeMat);
  // how thick is the thigh? the kilt lies on it and the hands lie on the kilt
  const A = STATUE.at, th = {}, kn = {};
  for (const { s } of sides) { th[s] = wp('thigh_' + s); kn[s] = wp('calf_' + s); }
  const mid = th.l.clone().lerp(kn.l, .5), top = hit(probe, mid.x, mid.y + .5, mid.z, 0, -1, 0);
  const thighR = top ? Math.max(.06, top.y - mid.y) : .09, KILT = .014;
  // arms: a two-bone reach that brings each wrist to rest on the kilt, elbow back and a little out
  for (const { s, sx } of sides) {
    const S = wp('upperarm_' + s), a = S.distanceTo(wp('lowerarm_' + s)), b = wp('lowerarm_' + s).distanceTo(wp('hand_' + s));
    const T = th[s].clone().lerp(kn[s], .5); T.y += thighR + KILT + .028;
    const to = T.clone().sub(S), d = Math.min(to.length(), (a + b) * .999), dir = to.clone().normalize();
    const along = (a * a - b * b + d * d) / (2 * d), rise = Math.sqrt(Math.max(0, a * a - along * along));
    const pole = V3(sx * .18, -.75, -.6); pole.addScaledVector(dir, -pole.dot(dir)).normalize();
    const E = S.clone().addScaledVector(dir, along).addScaledVector(pole, rise);
    aim('upperarm_' + s, 'lowerarm_' + s, E.clone().sub(S)); aim('lowerarm_' + s, 'hand_' + s, T.clone().sub(E));
    // hand flat on the thigh: fingers forward, knuckles level with the index finger on the inside
    const fwd = V3(0, -.06, 1).normalize(); aim('hand_' + s, 'middle_01_' + s, fwd);
    const across = wp('index_01_' + s).sub(wp('pinky_01_' + s)); across.addScaledVector(fwd, -across.dot(fwd)).normalize();
    const want = V3(-sx, 0, 0); want.addScaledVector(fwd, -want.dot(fwd)).normalize();
    turnWorld(bone('hand_' + s), new THREE.Quaternion().setFromUnitVectors(across, want));
    for (const f of ['index', 'middle', 'ring', 'pinky']) { aim(f + '_01_' + s, f + '_02_' + s, V3(0, -.1, 1)); aim(f + '_02_' + s, f + '_03_' + s, V3(0, -.3, 1)); }
    aim('thumb_01_' + s, 'thumb_02_' + s, V3(-sx * .5, -.1, 1)); aim('thumb_02_' + s, 'thumb_03_' + s, V3(-sx * .3, -.2, 1));
  }
  STATUE.parts = bake(); probe = new THREE.Mesh(STATUE.parts.find(p => !p.eyes).geo, probeMat);
  for (const n of ['Head', 'pelvis', 'foot_l', 'foot_r']) A[n] = wp(n);
  Object.assign(A, { thighR, KILT, thL: th.l, thR: th.r, knee: kn.l.clone().add(kn.r).multiplyScalar(.5) });
  // measure the head, chin, chest and shoulders so that everything he wears is fitted to him
  const H = A.Head, f = (x, y) => hit(probe, x, y, H.z + 1, 0, 0, -1);
  A.top = (hit(probe, H.x, H.y + 1, H.z + .02, 0, -1, 0) || V3(0, H.y + .21, 0)).y;
  A.side = Math.abs((hit(probe, 1, H.y + .11, H.z + .02, -1, 0, 0) || V3(.085, 0, 0)).x);
  A.brow = (f(0, H.y + .15) || V3(0, 0, H.z + .1)).z; A.back = (hit(probe, 0, H.y + .11, H.z - 1, 0, 0, 1) || V3(0, 0, H.z - .1)).z;
  let chin = null; for (let y = H.y + .08, prev = null; y > H.y - .08; y -= .004) { const p = f(0, y); if (prev && p && prev.z - p.z > .03) { chin = prev; break; } if (p) prev = p; }
  A.chin = chin || V3(0, H.y + .01, H.z + .09);
  A.lappets = [-1, 1].map(s => { const L = [], R = [];
    for (let y = A.chin.y + .02; y > A.chin.y - .24; y -= .015) { const a = f(s * .07, y), b = f(s * .125, y); if (a && b && a.z > H.z + .03 && b.z > H.z + .03) { a.z += .01; b.z += .01; L.push(a); R.push(b); } }
    if (L.length) { L.unshift(V3(s * .075, A.chin.y + .06, H.z + .02), V3(s * .072, L[0].y + .03, L[0].z - .02)); R.unshift(V3(s * .13, A.chin.y + .06, H.z + .02), V3(s * .128, R[0].y + .03, R[0].z - .02)); }
    return [L, R]; });
  A.collar = [[], []];
  for (let i = 0; i < 40; i++) { const t = i / 40 * Math.PI * 2, c = Math.cos(t), sn = Math.sin(t);
    [.08, .165].forEach((r, k) => { const zz = H.z - .015 + sn * r * (sn > 0 ? .5 : .7); let p = hit(probe, H.x + c * r, A.chin.y - .012, zz, 0, -1, 0); if (!p || p.y < A.chin.y - .17) p = V3(H.x + c * r, A.chin.y - (k ? .15 : .1), zz); p.y += .007; A.collar[k].push(p); }); }
}
function makeStatue() {
  const g = new THREE.Group(), K = 2.25, BASE = .5;
  box(g, mats.throne, 1.55, BASE - .07, 2.15, 0, (BASE - .07) / 2, .32, true);                     // plinth, under its gold cap
  box(g, mats.gold, 1.59, .07, 2.19, 0, BASE - .035, .32);
  if (!STATUE.parts.length) return g;
  const fig = new THREE.Group(); fig.scale.setScalar(K); fig.position.y = BASE; g.add(fig);
  for (const p of STATUE.parts) { const m = new THREE.Mesh(p.geo, p.eyes ? eyeMat : mats.statue); m.castShadow = !p.eyes; m.receiveShadow = !p.eyes; fig.add(m); }
  const A = STATUE.at, H = A.Head, P = A.pelvis, foot = A.foot_l.clone().add(A.foot_r).multiplyScalar(.5);
  // throne: seat block, high back with a gold rail, arm-height side slabs, footrest
  const seat = A.thL.y - A.thighR - .005, backZ = P.z - .2;
  box(fig, mats.throne, .62, seat, .52, P.x, seat / 2, P.z - .02, true);
  box(fig, mats.throne, .66, H.y - .02, .13, P.x, (H.y - .02) / 2, backZ - .065, true);
  box(fig, mats.gold, .68, .03, .15, P.x, H.y - .005, backZ - .065);
  for (const s of [-1, 1]) box(fig, mats.gold, .03, seat + .01, .5, P.x + s * .325, (seat + .01) / 2, P.z - .02);
  const rest = Math.max(.03, foot.y - .03);
  box(fig, mats.throne, .56, rest, .42, P.x, rest / 2, foot.z + .07, true);
  // the royal kilt: one pleated wrap over both thighs, from the waist to just above the knees
  if (!G.kilt) {
    const w = Math.abs(A.thR.x - A.thL.x) / 2 + A.thighR + A.KILT, hgt = A.thighR + A.KILT, r = hgt * .85, s = new THREE.Shape();
    s.moveTo(-w + r, -hgt); s.lineTo(w - r, -hgt); s.quadraticCurveTo(w, -hgt, w, -hgt + r); s.lineTo(w, hgt - r); s.quadraticCurveTo(w, hgt, w - r, hgt); s.lineTo(-w + r, hgt); s.quadraticCurveTo(-w, hgt, -w, hgt - r); s.lineTo(-w, -hgt + r); s.quadraticCurveTo(-w, -hgt, -w + r, -hgt);
    G.kilt = new THREE.ExtrudeGeometry(s, { depth: A.knee.z - P.z - .05, bevelEnabled: true, bevelSize: .008, bevelThickness: .008, bevelSegments: 2, curveSegments: 8 });
    G.nemesDome = new THREE.SphereGeometry(1, 28, 14, 0, Math.PI * 2, 0, Math.PI * .5);
    G.nemesHood = new THREE.SphereGeometry(1, 28, 18, Math.PI, Math.PI, 0, Math.PI * .76);
    G.lappets = A.lappets.filter(([L]) => L.length > 2).map(([L, R]) => bandGeo(L, R));
    G.collarBand = bandGeo(A.collar[0], A.collar[1], true);
  }
  put(fig, G.kilt, mats.linen, (A.thL.x + A.thR.x) / 2, A.thL.y, P.z - .03, true);
  // headcloth: a fitted cap, a gold brow band, the cloth standing out behind the ears, two lappets on the chest
  const cy = H.y + .14, cz = (A.brow + A.back) / 2, ry = A.top - cy + .014;
  const dome = put(fig, G.nemesDome, mats.nemes, H.x, cy, cz, true); dome.scale.set(A.side + .016, ry, (A.brow - A.back) / 2 + .016); dome.rotation.x = -.22;
  const band = put(fig, G.ring, mats.gold, H.x, cy + .004, cz + .002); band.rotation.x = Math.PI / 2 - .22; band.scale.set(A.side + .018, (A.brow - A.back) / 2 + .018, .11);
  const hood = put(fig, G.nemesHood, mats.nemes2, H.x, H.y + .03, cz + .012, true); hood.scale.set(A.side + .095, A.top - H.y - .03 + .012, (A.brow - A.back) / 2 + .03);
  for (const lg of G.lappets) { const m = new THREE.Mesh(lg, mats.nemes2); m.castShadow = true; fig.add(m); }
  const cobra = put(fig, G.cobra, mats.gold, H.x, cy + .035, A.brow + .004); cobra.rotation.x = .3;
  // false beard from the point of the chin, and the broad collar lying on chest and shoulders
  const beard = put(fig, G.beard, mats.nemes, H.x, A.chin.y - .045, A.chin.z - .02, true); beard.rotation.x = .12; beard.scale.setScalar(.72);
  const collar = new THREE.Mesh(G.collarBand, mats.collar); fig.add(collar);
  return g;
}
// ---------- Anubis guardians ----------
// "Anubis-like humanoid statue" by haidermughal12 (Sketchfab, CC BY 4.0 — see art/3d/anubis/CREDITS.txt).
// If art/3d/anubis/anubis.glb is present, the entrance room is guarded by two of him on carved plinths;
// otherwise the seated kings above stand in.
const ANUBIS = { src: null, H: 3.3, TURN: 0, PLINTH: 1.3 };      // TURN: extra yaw if the model does not face +z
function makeAnubis() {
  const g = new THREE.Group(), BASE = .55, src = ANUBIS.src;
  // No two faces may share a plane, or they flicker as the camera moves: the gold cap is the top of the plinth
  // (the stone stops under it), the inscribed band stands clear of the stone, and he stands a hair above the gold.
  const CAP = .06, P = ANUBIS.PLINTH;
  box(g, mats.throne, P, BASE - CAP, P, 0, (BASE - CAP) / 2, 0, true);                                  // plinth
  box(g, mats.gold, P + .04, CAP, P + .04, 0, BASE - CAP / 2, 0); box(g, mats.gold, P + .04, .04, P + .04, 0, .025, 0);
  box(g, mats.plinthText, P + .02, BASE - .16, P + .02, 0, (BASE - CAP) / 2, 0);                         // inscribed band all round
  const fig = src.clone(true); fig.rotation.y = ANUBIS.TURN; g.add(fig);
  const bb = new THREE.Box3().setFromObject(fig), size = bb.getSize(new THREE.Vector3()), k = ANUBIS.H / size.y;
  fig.scale.setScalar(k); bb.setFromObject(fig); const c = bb.getCenter(new THREE.Vector3());
  fig.position.set(-c.x, BASE + .004 - bb.min.y, -c.z);
  return g;
}
function plinthTexture() {                             // a band of text cut into the plinth, its signs picked out in blue
  const W = 1024, H = 128, c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d');
  g.fillStyle = '#b79a6c'; g.fillRect(0, 0, W, H);
  for (let i = 0; i < 2500; i++) { g.fillStyle = `rgba(${Math.random() < .5 ? '60,40,20' : '240,220,180'},${rnd(.04, .16)})`; g.fillRect(rnd(0, W), rnd(0, H), rnd(1, 3), rnd(1, 3)); }
  g.fillStyle = '#1e1a14'; g.fillRect(0, 8, W, 4); g.fillRect(0, H - 12, W, 4);
  for (let x = 40; x < W; x += 62) glyph(g, x, H / 2, 64, Math.random() < .75 ? '#21468f' : '#1e1a14');
  return finish(c, 4);
}
function stripeTexture(a, b, n, vertical = false) {     // the blue-and-gold stripes of the royal headcloth
  const c = document.createElement('canvas'); c.width = c.height = 128; const g = c.getContext('2d');
  for (let i = 0; i < n; i++) { g.fillStyle = i % 2 ? a : b; if (vertical) g.fillRect(i * 128 / n, 0, 128 / n + 1, 128); else g.fillRect(0, i * 128 / n, 128, 128 / n + 1); }
  for (let i = 0; i < 500; i++) { g.fillStyle = `rgba(${Math.random() < .5 ? '0,0,0' : '230,200,140'},${rnd(.05, .2)})`; g.fillRect(rnd(0, 128), rnd(0, 128), rnd(1, 4), rnd(1, 3)); }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; return t;
}
function carvedStoneTexture() {                       // fine-grained stone with no block joints, for sculpture
  const c = document.createElement('canvas'); c.width = c.height = 256; const g = c.getContext('2d');
  g.fillStyle = '#b79a6c'; g.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 5000; i++) { g.fillStyle = `rgba(${Math.random() < .5 ? '60,40,20' : '240,220,180'},${rnd(.04, .16)})`; g.fillRect(rnd(0, 256), rnd(0, 256), rnd(1, 3), rnd(1, 3)); }
  for (let i = 0; i < 40; i++) { const x = rnd(0, 256), y = rnd(0, 256), r = rnd(10, 40), gr = g.createRadialGradient(x, y, 1, x, y, r); gr.addColorStop(0, `rgba(${Math.random() < .5 ? '70,50,30' : '225,200,150'},.18)`); gr.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = gr; g.fillRect(x - r, y - r, r * 2, r * 2); }
  g.strokeStyle = 'rgba(50,32,14,.5)'; g.lineWidth = 1.2;
  for (let i = 0; i < 7; i++) { let x = rnd(0, 256), y = rnd(0, 256); g.beginPath(); g.moveTo(x, y); for (let k = 0; k < 8; k++) { x += rnd(-14, 14); y += rnd(6, 20); g.lineTo(x, y); } g.stroke(); }   // hairline cracks
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; return t;
}

// ---------- braziers ----------
// A bronze fire-bowl on a fluted stand, heaped with glowing coals. A pair flanks every doorway; they share
// one light between them, so the doorway is the brightest thing in each room and draws the eye on.
// Downloaded braziers (Sketchfab, CC BY 4.0 — art/3d/brazier/CREDITS.txt), normalised on load: base at y = 0, centred,
// `top` = where the fire sits. "Brazier" by mSameja stands at the doorways; "Brazier Snake" by fly4xy burns in the
// offering rooms.
const BRAZ = { tall: null, snake: null };
function fitModel(scene, height) {
  const w = new THREE.Group(); w.add(scene); let b = new THREE.Box3().setFromObject(w);
  w.scale.setScalar(height / b.getSize(new THREE.Vector3()).y); b.setFromObject(w);
  const c = b.getCenter(new THREE.Vector3()); w.position.set(-c.x, -b.min.y, -c.z);
  w.traverse(m => { if (m.isMesh) { m.castShadow = m.receiveShadow = true; } });
  const g = new THREE.Group(); g.add(w); return { g, top: height };
}
function makeBrazier(light = null) {
  if (BRAZ.tall) {
    const g = BRAZ.tall.g.clone(true), y = BRAZ.tall.top - .2;
    const glow = sprite(tex.halo, { opacity: .2 }); glow.position.y = y + .1; glow.scale.setScalar(.9); g.add(glow);
    addFlame(g, y, .42, light, light ? light.intensity : 0);
    return g;
  }
  const g = new THREE.Group();
  put(g, G.brazierStand, mats.bronze, 0, 0, 0, true);
  const bowl = put(g, G.firebowl, mats.bronze, 0, .86, 0, true); bowl.scale.setScalar(.78);
  const coals = put(g, G.ball, mats.coal, 0, 1.06, 0); coals.scale.set(.24, .07, .24);
  const glow = sprite(tex.halo, { opacity: .22 }); glow.position.y = 1.1; glow.scale.setScalar(.9); g.add(glow);
  addFlame(g, 1.04, .4, light, light ? light.intensity : 0);
  return g;
}

// ---------- wall lights ----------
// A full-size version of the explorer's torch, set in a wrought-iron holder: wall plate, two arms,
// a ring that grips the shaft and a cup that takes its foot. Built facing +x; buildSegment turns it
// to face into the corridor. The torch leans out from the wall and its fire still burns straight up.
// A wall torch: a flared gold cup on a gold bracket, burning a big open flame. Built facing +x; buildSegment
// turns it to face into the corridor.
// "Torch" by DJMaesen (Sketchfab, CC BY 4.0 — art/3d/torch/CREDITS.txt): an iron cage on a wall bracket. Normalised
// on load so its wall plate sits at x = 0 and it reaches out along +x, CAGE.y high; our flame and light burn in its cage.
const TORCH = { src: null, H: 1.25, fire: new THREE.Vector3(), TURN: Math.PI / 2 };   // TURN: the model reaches out along its own z
function makeSconce(intensity = 12) {
  if (TORCH.src) {
    const grp = new THREE.Group(); grp.add(TORCH.src.clone(true));
    const coals = put(grp, G.ball, mats.coal, TORCH.fire.x, TORCH.fire.y - .04, TORCH.fire.z); coals.scale.set(.06, .03, .06);
    const fire = new THREE.Group(); fire.position.copy(TORCH.fire); grp.add(fire);
    const light = new THREE.PointLight(0xffc080, intensity * .8, 16, 2); light.position.set(.25, .3, 0); fire.add(light);   // a little clear of the wall
    addFlame(fire, 0, .4, light, intensity * .8);
    return grp;
  }
  const grp = new THREE.Group();
  box(grp, mats.gold, .05, .62, .24, .025, -.36, 0);                                              // wall plate
  box(grp, mats.pillar, .055, .46, .16, .03, -.36, 0);                                            // its dark inset
  const arm = box(grp, mats.gold, .56, .055, .07, .26, -.5, 0, true); arm.rotation.z = .62;        // the bracket rising to the cup
  box(grp, mats.gold, .3, .045, .06, .15, -.62, 0, true);
  put(grp, G.torchCup, mats.gold, .5, -.26, 0, true);
  const coals = put(grp, G.ball, mats.coal, .5, .08, 0); coals.scale.set(.17, .04, .17);
  const fire = new THREE.Group(); fire.position.set(.5, .09, 0); grp.add(fire);
  const light = new THREE.PointLight(0xffc080, intensity, 16, 2); light.position.y = .35; fire.add(light);
  addFlame(fire, 0, .38, light, intensity);
  return grp;
}

// A torch pedestal: a square carved stone pillar with gold bands and a panel of signs, burning a fire bowl on top
// (the cobra brazier when downloaded). No light of its own: the flame and its glow carry it.
// "Egyptian pillar V2" by Kristiyan Marinov (Sketchfab, CC BY 4.0 — art/3d/column/CREDITS.txt), its carved signs and
// bands gilded. Fitted on load to stand from the platform to the ceiling, a little slimmer than modelled.
const COLUMN = { src: null };
// emblems over the doorways, one per room in turn (art/3d/emblems/CREDITS.txt): Eye of Horus, Udjat Eye of Ra, ankh, cobra
// The current and adjacent lintels can be visible at entry. The next two
// are beyond the 34-unit fog plane. Never renumber doors on a failed load.
const EMBLEM_NAMES = ['horus', 'udjat', 'ankh', 'uraeus'];
const emblemIndex = r => ((r % EMBLEM_NAMES.length) + EMBLEM_NAMES.length) % EMBLEM_NAMES.length;
const emblemSources = EMBLEM_NAMES.map(() => null);
function addEmblem(segment, index, source) {
  const slot = segment.userData.emblems[index];
  if (!source || slot.children.length) return;
  // A late download must not change a doorway already on screen. Reconsider
  // that slot at the next placement, using the segment's current room.
  const ahead = segment.userData.room - room;
  if (API.ready && slot.visible && ahead >= 0 && ahead <= (runTween ? 2 : 1)) return;
  slot.add(source.clone(true));
}
function installEmblem(index, asset) {
  if (!asset || signal.aborted) return;
  const source = fitEmblem(asset.scene, .78);
  source.traverse(m => {
    if (m.isMesh && m.material) {
      m.material.envMap = tex.env;
      m.material.envMapIntensity = .7;
    }
  });
  emblemSources[index] = source;
  for (const segment of segs) addEmblem(segment, index, source);
}
function fitEmblem(scene, h) {                         // stand an emblem flat on the wall, facing +z, h tall, centred
  const w = new THREE.Group(); w.add(scene); w.updateMatrixWorld(true); let b = new THREE.Box3().setFromObject(w), sz = b.getSize(new THREE.Vector3());
  if (sz.z > sz.x) { scene.rotation.y = Math.PI / 2; w.updateMatrixWorld(true); b.setFromObject(w); sz = b.getSize(new THREE.Vector3()); }
  const k = Math.min(h / sz.y, h * 1.6 / sz.x); scene.scale.multiplyScalar(k); w.updateMatrixWorld(true); b.setFromObject(w);
  const c = b.getCenter(new THREE.Vector3()); scene.position.x -= c.x; scene.position.y -= c.y; scene.position.z -= b.min.z;
  w.traverse(m => { if (m.isMesh) { m.castShadow = false; m.receiveShadow = true; } }); return w;
}
// The composer renders without MSAA. Integrate each painted stripe over a pixel
// so a subpixel camera movement doesn't toggle an entire row of trim.
const bandGLSL = `
  float bandCoverage(float y, float lo, float hi) {
    float pixel = max(fwidth(y), 1e-5);
    return clamp((y - lo) / pixel + .5, 0., 1.) - clamp((y - hi) / pixel + .5, 0., 1.);
  }`;

// painted turquoise bands on the pillar, edged in gold: one under the capital, one above the base ring
function tealBands(mat) {
  mat.onBeforeCompile = sh => {
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vBand;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvBand = position;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', `#include <common>
      varying vec3 vBand;
      ${bandGLSL}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
      { float y = vBand.y, radius = length(vBand.xz);
        float shaft = clamp((1.02 - radius) / max(fwidth(radius), 1e-5) + .5, 0., 1.);
        float teal = (bandCoverage(y, 3.62, 4.02) + bandCoverage(y, .62, 1.0)) * shaft;
        float gold = (bandCoverage(y, 3.56, 4.08) + bandCoverage(y, .56, 1.06)) * shaft - teal;
        diffuseColor.rgb = diffuseColor.rgb * (1. - teal - gold)
                         + vec3(.05, .62, .66) * teal + vec3(.78, .56, .2) * gold; }`);
  };
  mat.customProgramCacheKey = () => 'tealBands'; mat.needsUpdate = true;
}
// Paint the 7 cm strip directly on the four faces of the fire pedestal.
// The shaft and its trim now share a depth surface, even in distant rooms.
const PEDESTAL_HEIGHT = 1.05;
function pedestalBand(mat) {
  mat.onBeforeCompile = sh => {
    sh.uniforms.trimColor = { value: new THREE.Color(0x16aaa6) };
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying float belowCap;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        belowCap = (.5 - position.y) * ${PEDESTAL_HEIGHT};`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        varying float belowCap;
        uniform vec3 trimColor;
        ${bandGLSL}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        float trim = bandCoverage(belowCap, .025, .095);
        diffuseColor.rgb = mix(diffuseColor.rgb, trimColor, trim);`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        roughnessFactor = mix(roughnessFactor, .8, trim);`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        normal = normalize(mix(normal, nonPerturbedNormal, trim));`);
  };
  mat.customProgramCacheKey = () => 'pedestalBand';
}
// the pillar's wide flared foot in solid satin gold, so it stands out against the platform: picked in the shader by
// the model's own coordinates (wider than the shaft, in its lower part), with a soft edge where it meets the shaft
function goldFoot(mat) {
  mat.onBeforeCompile = sh => {
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vFoot;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvFoot = position;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vFoot;\nfloat footK(){ return smoothstep(1.12, 1.22, length(vFoot.xz)) * (1. - step(1.2, vFoot.y)); }')
      .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb = mix(diffuseColor.rgb, vec3(.72, .5, .22), footK());   // painted ochre foot')
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, .8, footK());')
      .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nmetalnessFactor = mix(metalnessFactor, 0., footK());');
  };
  mat.customProgramCacheKey = () => 'goldFoot'; mat.needsUpdate = true;
}
// the colonnade stands outside the explorer's pool of light: it need not draw itself into the shadow map
function noShadow(o) { o.traverse(m => { if (m.isMesh) m.castShadow = m.receiveShadow = false; }); }   // nor take his shadow: at that grazing angle it only crawls
function makePedestal() {
  const g = new THREE.Group(), H = PEDESTAL_HEIGHT;
  put(g, bevelSlab(.8, .14, .8), mats.pedCap, 0, 0, 0, true);                         // base slab
  box(g, mats.pedStone, .6, H, .6, 0, .14 + H / 2, 0, true);                          // the shaft, carved on all four faces
  put(g, bevelSlab(.76, .13, .76), mats.pedCap, 0, .14 + H, 0, true);                 // capping slab
  const top = .14 + H + .13;
  if (BRAZ.snake) { const b = BRAZ.snake.g.clone(true); b.scale.setScalar(.8); b.position.y = top; g.add(b);
    const coals = put(g, G.ball, mats.coal, 0, top + BRAZ.snake.top * .8 - .1, 0); coals.scale.set(.2, .04, .2);
    const fire = new THREE.Group(); fire.position.y = top + BRAZ.snake.top * .8 - .08; g.add(fire); addFlame(fire, 0, .32, null, 0); }
  else { const bowl = put(g, G.firebowl, mats.bronze, 0, top, 0, true); bowl.scale.setScalar(.6); addFlame(g, top + .18, .32, null, 0); }
  const glow = sprite(tex.halo, { opacity: .22 }); glow.position.y = top + .3; glow.scale.setScalar(1.1); g.add(glow);
  return g;
}
// a square stone slab w x h x d (base at y = 0) with chamfered, worn edges, cached by size
function bevelSlab(w, h, d) {
  const key = 'slab' + w + h + d; if (G[key]) return G[key];
  const c = .035, sh = new THREE.Shape(); sh.moveTo(-w / 2 + c, -d / 2 + c); sh.lineTo(w / 2 - c, -d / 2 + c); sh.lineTo(w / 2 - c, d / 2 - c); sh.lineTo(-w / 2 + c, d / 2 - c); sh.closePath();
  const geo = new THREE.ExtrudeGeometry(sh, { depth: h - 2 * c, bevelEnabled: true, bevelThickness: c, bevelSize: c, bevelSegments: 2, curveSegments: 1 });
  geo.rotateX(-Math.PI / 2); geo.translate(0, c, 0);
  const p = geo.attributes.position, uv = geo.attributes.uv;                           // planar UVs in metres so the stone grain tiles evenly
  for (let i = 0; i < p.count; i++) uv.setXY(i, (p.getX(i) + p.getZ(i)) * 1.2, p.getY(i) * 1.2 + p.getZ(i) * .6);
  return (G[key] = geo);
}
// weathered sandstone for the pedestals: grain, pits and chips in colour and relief, corners worn darker, and
// (for the shaft) a sunk panel of signs in a frame on each face
function pedestalStone(carve) {
  const S = 512, h = stoneHeight(S, S, 2.2), c = document.createElement('canvas'); c.width = c.height = S; const g = c.getContext('2d'), img = g.createImageData(S, S);
  const m = document.createElement('canvas'); m.width = m.height = S; const mg = m.getContext('2d');
  if (carve) { mg.strokeStyle = mg.fillStyle = '#fff'; mg.lineWidth = 9; mg.strokeRect(96, 70, S - 192, S - 140);
    for (let k = 0; k < 4; k++) sign(mg, SIGNS[(Math.random() * SIGNS.length) | 0], S / 2, 125 + k * 88, 70, '#fff'); }
  mg.filter = 'blur(2px)'; mg.drawImage(m, 0, 0); const md = mg.getImageData(0, 0, S, S).data;
  for (let i = 0; i < S * S; i++) {
    const x = i % S, y = (i / S) | 0, cut = md[i * 4] / 255, e = Math.min(x, y, S - 1 - x, S - 1 - y) / S, wear = Math.max(0, 1 - e / .06);
    h[i] -= cut * .5 + wear * .25;
    const k = (.66 + .5 * h[i]) * (1 - wear * .25) * (1 - cut * .22);
    img.data[i * 4] = Math.min(255, 196 * k); img.data[i * 4 + 1] = Math.min(255, 156 * k); img.data[i * 4 + 2] = Math.min(255, 110 * k); img.data[i * 4 + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  return { map: finish(c, 8), nrm: normalFromHeight(h, S, S, 18) };
}
function buildKit(i, g) {
  const k = new THREE.Group(); g.add(k);
  const X = KX;
  if (i === 0) {            // guardians: two seated statues watching the path
    for (const s of [-1, 1]) {
      // facing straight down the corridor, the back of the plinth flush against the door pillar, clear of the skirting
      const half = (ANUBIS.src ? ANUBIS.PLINTH : 1.59) / 2 + .02, sx = KX - .3 - half;
      const st = ANUBIS.src ? makeAnubis() : makeStatue(); st.position.set(s * sx, 0, -ROOM + 1.2 + half + (ANUBIS.src ? 0 : .5)); k.add(st);
      if (ANUBIS.src) { const glow = sprite(tex.goldGlow, { opacity: .18 }); glow.position.set(st.position.x, .7, st.position.z + .8); glow.scale.set(2.4, 1, 1); k.add(glow); }
    }
    makeHeap(.5, k, -(X - 1.0), -3.0); const u0 = makeUrn(1.1); u0.position.set(X - .8, 0, -3.2); k.add(u0);
  } else if (i === 1) {     // treasure room
    makeHeap(1.05, k, -(X - 1.2), -9.2); makeHeap(.8, k, X - 1.1, -10.0); makeHeap(.6, k, X - .9, -3.0); makeHeap(.45, k, -(X - .8), -3.6);
    const open = makeLegacyChest(), closed = makeLegacyChest();
    open.position.set(X - 1.0, 0, -8.2); open.rotation.y = -1.1;
    closed.position.set(-(X - .9), 0, -11.2); closed.rotation.y = 1.3;
    k.add(open, closed);
    const coins = [-.2,.2].map(x => makeHeap(.22, open, x, 0, { spill: false }));
    for (const pile of coins) pile.position.y = .52;
    k.userData.chests = { open, closed, coins };
  } else if (i === 2) {     // sarcophagi standing against the walls
    for (const s of [-1, 1]) {
      // the downloaded coffin stands leaning back against a pillar of the colonnade, open side to the walkway
      const sc = makeSarcophagus(); sc.position.set(s * (X - .75), 0, -9.4); sc.rotation.y = -s * (Math.PI / 2 - .5); k.add(sc);
      (k.userData.coffins ||= []).push([s, sc]);
      for (const dz of [-1.2, 1.2]) { const u = makeUrn(rnd(.8, 1.15)); u.position.set(s * (X - .65), 0, -9.2 + dz); k.add(u); }
    }
    makeHeap(.5, k, X - .9, -3.1);
  } else if (i === 3) {     // ruin: broken columns, rubble, a shaft of cool light from a crack above
    // no standing columns here any more (next to the colonnade they read as a second, inner row): only what has fallen
    const d0 = put(k, G.column, mats.columnRound, X - 1.3, .46, -9.4, true); d0.scale.y = .45; d0.rotation.set(0, -.4, Math.PI / 2);
    const d1 = put(k, G.column, mats.columnRound, -(X - 1.9), .46, -7.6, true); d1.scale.y = .5; d1.rotation.set(0, .5, Math.PI / 2);
    const d2 = put(k, G.column, mats.columnRound, -(X - 1.2), .46, -3.4, true); d2.scale.y = .3; d2.rotation.set(0, -.3, Math.PI / 2);
    for (let n = 0; n < 9; n++) { const r = put(k, G.rocks[n % 3], mats.rock, (Math.random() < .5 ? -1 : 1) * rnd(X - 1.9, X - .5), .14, rnd(-11.5, -2.5), true); const s = rnd(.18, .5); r.scale.set(s, s * .7, s); r.rotation.set(rnd(0, 6), rnd(0, 6), 0); }
    const shaft = new THREE.Mesh(G.shaft, softBeam(0x9fe0d0, .06));
    shaft.position.set(X - 2.2, HEIGHT / 2, -6.0); shaft.rotation.z = .12; k.add(shaft);
    const pool = sprite(tex.goldGlow, { opacity: .22, color: 0x9fe0d0 }); pool.position.set(X - 2.5, .3, -6.0); pool.scale.set(3.4, 1.2, 1); k.add(pool);
    makeHeap(.4, k, X - 2.4, -6.1);
  } else {                  // offering room: rows of urns and gold bowls
    for (const s of [-1, 1]) {
      for (let n = 0; n < 4; n++) { const u = makeUrn(rnd(.85, 1.35), n % 2 ? mats.clay : mats.clay2); u.position.set(s * (X - .7 - (n % 2) * .25), 0, -8.2 - n * .95); k.add(u); }
      // a fire bowl on a plinth: the snake brazier when downloaded, else the gold bowl
      box(k, mats.pillar, .9, .5, .9, s * (X - .9), .25, -3.2, true);
      if (BRAZ.snake) { const b = BRAZ.snake.g.clone(true); b.position.set(s * (X - .9), .5, -3.2); b.rotation.y = s > 0 ? Math.PI : 0; k.add(b);
        const coals = put(k, G.ball, mats.coal, s * (X - .9), .5 + BRAZ.snake.top - .12, -3.2); coals.scale.set(.25, .05, .25);
        const fire = new THREE.Group(); fire.position.set(s * (X - .9), .5 + BRAZ.snake.top - .1, -3.2); k.add(fire); addFlame(fire, 0, .36, null, 0); }
      else { const bowl = put(k, G.bowl, mats.gold, s * (X - .9), .62, -3.2, true); bowl.rotation.y = 1; }
      if (!BRAZ.snake) addGlint(k, s * (X - .9), .9, -3.2, .6);
    }
    makeHeap(.55, k, -(X - 1.5), -10.4);
  }
  return k;
}

let wallN = 0;
function buildSegment() {
  const g = new THREE.Group(), pedestalParts = [];
  const bed = put(g, G.floor, mats.grout, 0, -.045, -ROOM / 2); bed.rotation.x = -Math.PI / 2;               // the dark bed the slabs are laid in
  const slabs = new THREE.Mesh(slabFloorGeo(), mats.slab); slabs.receiveShadow = true; g.add(slabs);      // the floor itself: real stone slabs
  const ceil = put(g, G.floor, mats.ceil, 0, HEIGHT, -ROOM / 2); ceil.rotation.x = Math.PI / 2;
  for (const z of [-ROOM * .3, -ROOM * .66]) box(g, mats.beam, HALF_W * 2, .4, .7, 0, HEIGHT - .2, z);
  for (const s of [-1, 1]) {
    const wall = put(g, G.wall, mats.walls[wallN++ % mats.walls.length], s * HALF_W, HEIGHT / 2, -ROOM / 2); wall.rotation.y = -s * Math.PI / 2;
    // the raised platform along this side, a gold edge where it meets the walkway, the skirting at the wall
    noShadow(box(g, mats.platform, HALF_W - KX, PLAT_H, ROOM, s * (KX + HALF_W) / 2, PLAT_H / 2, -ROOM / 2, true));
    box(g, mats.gold, .05, .05, ROOM, s * (KX + .02), PLAT_H - .02, -ROOM / 2);   // its top 5 mm above the platform's, so they never share a plane
    box(g, mats.pillar, .3, .4, ROOM, s * (HALF_W - .15), PLAT_H + .2, -ROOM / 2);
    box(g, mats.gold, .32, .035, ROOM, s * (HALF_W - .15), PLAT_H + .4175, -ROOM / 2);
    const sand = put(g, G.sand, mats.sand, s * (KX - 1.1), .02, -ROOM / 2); sand.rotation.set(-Math.PI / 2, 0, s > 0 ? Math.PI : 0); sand.receiveShadow = true;
    // sand blown up against the platform step along the walkway: low soft mounds
    for (let z = -rnd(.5, 1.5); z > -ROOM + 1.6; z -= rnd(1.4, 2.6)) {
      const m = put(g, G.sandMound, mats.sandMound, s * (KX - rnd(.05, .2)), 0, z); m.scale.set(rnd(.5, .85), rnd(.1, .2), rnd(.8, 1.5)); m.rotation.y = rnd(-.3, .3); m.receiveShadow = true;
    }
    // and round the feet of the pillars and pedestals on the platform
    for (const z of [-1.6, -5.4, -9.2, -3.5, -7.3, -11.1]) if (Math.random() < .75) {
      const m = put(g, G.sandMound, mats.sandMound, s * (COL_X + rnd(-.7, .7)), PLAT_H, z + rnd(-.6, .6)); m.scale.set(rnd(.4, .7), rnd(.06, .12), rnd(.4, .8)); m.rotation.y = rnd(0, 3); m.receiveShadow = true;
    }
    // a painted turquoise frieze along the wall above the platform
    { const f = put(g, G.frieze, mats.frieze, s * (HALF_W - .025), PLAT_H + 1.05, -ROOM / 2); f.rotation.y = -s * Math.PI / 2; }
    // the colonnade: great lotus pillars marching toward the doorway, carved torch pedestals between them
    for (const z of [-1.6, -5.4, -9.2]) {
      const c = COLUMN.src ? COLUMN.src.clone(true) : makePapyrus(HEIGHT - PLAT_H - .01 - (PAP.BASE + PAP.CAP + PAP.ABACUS) * 1.15); if (!COLUMN.src) c.scale.setScalar(1.15);
      c.position.set(s * COL_X, PLAT_H + .004, z); noShadow(c); g.add(c);
    }
    for (const z of [-3.5, -7.3, -11.1]) { const p = makePedestal(); p.position.set(s * COL_X, PLAT_H + .004, z); noShadow(p); g.add(p);
      // Pedestal roots translate only. Keep the transparent flames and imported subtrees separate.
      for (const part of p.children) {
        if (part.isMesh && !part.children.length && !part.material.transparent) pedestalParts.push(part);
      }
      floorPool(g, s * COL_X, PLAT_H + .012, z, 3.4, mats.firePool); }                    // the fire bowl's warm light on the platform round it
    // doorway at the far end of the room
    // the jambs stop under the lintel: running them to the ceiling put their faces in exactly the same plane as the
    // lintel's, and the two flickered through each other in the top corners whenever the camera moved a hair
    const jw = HALF_W - DOOR, jx = s * (DOOR + HALF_W) / 2;
    box(g, mats.jamb, jw, 4.7, 1.2, jx, 4.7 / 2, -ROOM + .6, true);
    box(g, mats.pillar, jw + .3, .4, 1.5, jx, 4.5, -ROOM + .6);
    box(g, mats.pillar, jw + .3, .5, 1.5, jx, .25, -ROOM + .6);
    const tv = put(g, G.torusRod, mats.binding, s * DOOR, 2.4, -ROOM + 1.2, true); tv.scale.y = 3.8;     // the round torus moulding up the jamb
    // torch in an iron holder on the wall, mid-room
    const t = makeSconce(); t.scale.setScalar(1.15); t.position.set(s * (HALF_W - .02), 2.5 + PLAT_H, -6.35); t.rotation.y = s > 0 ? Math.PI : 0; g.add(t);
    // hanging roots
    for (let n = 0; n < 3; n++) { const len = rnd(.7, 2.4); box(g, mats.vine, .05, len, .05, s * rnd(HALF_W - 1.3, HALF_W - .15), HEIGHT - len / 2, rnd(-ROOM + 2, -1)); }
    // a little spilled gold in every room
    makeHeap(rnd(.28, .4), g, s * (KX - rnd(.7, 1.2)), -ROOM + rnd(1.8, 2.6));
  }
  const doorLight = new THREE.PointLight(0xffa060, 22, 11, 2); doorLight.position.set(0, 1.7, -ROOM + 2.1); g.add(doorLight);
  // (no standing braziers at the doorway any more: the snake fire bowls on the pedestals light the hall)
  box(g, mats.lintel, HALF_W * 2, HEIGHT - 4.7, 1.2, 0, 4.7 + (HEIGHT - 4.7) / 2, -ROOM + .6);       // lintel
  { const th = put(g, G.torusRod, mats.binding, 0, 4.75, -ROOM + 1.22, true); th.scale.y = 4.4; th.rotation.z = Math.PI / 2; }   // and across the top
  box(g, mats.gold, DOOR * 2, .2, 1.3, 0, 4.6, -ROOM + .6);
  put(g, G.cornice, mats.cornice, 0, HEIGHT - .52, -ROOM + 1.2, true);                          // gorge cornice over the doorway
  // on the lintel this room's emblem, one of them shown per room, on a dark turquoise plaque rimmed in gold so the
  // bronze symbol reads against the carved stone
  if (!G.plaque) { const oval = (rx, ry) => { const sh = new THREE.Shape(); sh.absellipse(0, 0, rx, ry, 0, Math.PI * 2); return sh; };
    const ex = { depth: .03, bevelEnabled: true, bevelThickness: .015, bevelSize: .015, bevelSegments: 3, curveSegments: 48 };
    G.plaque = new THREE.ExtrudeGeometry(oval(.8, .44), ex); G.plaqueRim = new THREE.ExtrudeGeometry(oval(.86, .5), { ...ex, depth: .02 });
    mats.plaque = new THREE.MeshStandardMaterial({ color: 0x0c2a2b, roughness: .55, metalness: .1 });
    mats.plaqueRim = new THREE.MeshStandardMaterial({ color: 0xc99a44, roughness: .35, metalness: .85, envMap: tex.env, envMapIntensity: .6 }); }
  put(g, G.plaqueRim, mats.plaqueRim, 0, 5.2, -ROOM + 1.2); put(g, G.plaque, mats.plaque, 0, 5.2, -ROOM + 1.215);
  // Reserve draw order before asynchronous completion. Each slot travels
  // with its segment, including across jumps and resets.
  g.userData.emblems = EMBLEM_NAMES.map(() => {
    const slot = new THREE.Group();
    slot.position.set(0, 5.2, -ROOM + 1.265);
    slot.visible = false;
    g.add(slot);
    return slot;
  });
  addGlint(g, 0, 5.16, -ROOM + 1.4, .9);
  { // a cool beam from a gap in the roof: a real light making a pool on the floor, and its shaft in the haze
    const z = -ROOM * .58, x = 0, sp = new THREE.SpotLight(0x7fe0e0, 22, 9, .38, .9, 1.2);   // centred over the walkway
    sp.position.set(x, HEIGHT - .1, z); sp.target.position.set(x, 0, z); g.add(sp, sp.target);
    const beam = new THREE.Mesh(G.shaft, mats.beam); beam.position.set(x, HEIGHT / 2, z); beam.scale.set(.9, 1, .9); g.add(beam);
    floorPool(g, x, .012, z, 3.2, mats.beamPool);                                         // and where it lands
  }

  for (let i = 0; i < 10; i++) {                               // low mist lying along the floor, drifting slowly
    const m = sprite(tex.puff, { blend: THREE.NormalBlending, opacity: rnd(.5, .62), color: 0x1d6b6c });   // dark teal
    m.position.set(rnd(-KX + .5, KX - .5), rnd(.2, .45), -rnd(.5, ROOM - .5)); m.scale.set(rnd(4.5, 7.5), rnd(1, 1.6), 1);
    m.userData = { x0: m.position.x, ph: rnd(0, 6.28), sp: rnd(.15, .3) }; g.add(m); mists.push(m);
  }
  // drifts of blown sand across the walkway slabs: heavier toward the sides, lighter in the middle
  for (let i = 0; i < 7; i++) {
    const side = Math.random() < .7, x = side ? (Math.random() < .5 ? -1 : 1) * rnd(1.4, KX - .3) : rnd(-1.2, 1.2), size = side ? rnd(1.6, 2.8) : rnd(1, 1.7);
    const d = new THREE.Mesh(G.pool, mats.sandPatch[i % mats.sandPatch.length]); d.rotation.set(-Math.PI / 2, 0, rnd(0, 6.28)); d.position.set(x, .014 + i * .0006, -rnd(1, ROOM - 1.4));
    d.scale.set(size * rnd(.9, 1.6), size, 1); d.material.opacity = side ? 1 : .7; d.receiveShadow = true; g.add(d);
  }
  g.userData.kits = []; for (let i = 0; i < KITS; i++) g.userData.kits.push(buildKit(i, g));
  // Batch only direct, static, opaque duplicates with identical lighting flags.
  const batches = new Map();
  for (const m of [...g.children, ...pedestalParts]) {
    if (!m.isMesh || m.children.length || m.material.transparent) continue;
    if (m.parent === g && m.geometry !== BOX && m.geometry !== G.sandMound) continue;
    const id = [m.geometry.id, m.material.id, m.castShadow, m.receiveShadow].join('/');
    if (!batches.has(id)) batches.set(id, []);
    batches.get(id).push(m);
  }
  for (const group of batches.values()) {
    if (group.length < 3) continue;
    const first = group[0], batch = new THREE.InstancedMesh(first.geometry, first.material, group.length);
    batch.castShadow = first.castShadow; batch.receiveShadow = first.receiveShadow;
    group.forEach((m, i) => {
      if (m.parent !== g) m.position.add(m.parent.position);
      m.updateMatrix();
      batch.setMatrixAt(i, m.matrix);
      m.removeFromParent();
    });
    g.add(batch);
  }
  // The shell and props move only with the room. Keep sprites, mixers and bones live.
  g.traverse(m => {
    if (m.isGroup || (m.isMesh && !m.isSkinnedMesh && !m.children.length)) {
      m.updateMatrix();
      m.matrixAutoUpdate = false;
    }
  });
  scene.add(g); return g;
}
const kitOf = r => r <= 0 ? 0 : (r * 3 + (r >> 2)) % KITS;
function placeSegments() {
  // rooms room-1 .. room+3 are on stage; each segment object keeps showing the same room until it scrolls off
  for (let r = room - 1; r < room - 1 + SEGMENTS; r++) {
    const s = segs[((r % SEGMENTS) + SEGMENTS) % SEGMENTS];
    if (s.userData.room !== r) {
      s.position.z = -r * ROOM;
      s.updateMatrix();
    }
    const kit = kitOf(r); s.userData.kits.forEach((k, i) => {
      if (k.visible && i !== kit) k.visible = false;
      upgradeKit(k);
      k.visible = i === kit;
      if (!k.visible && k.parent && i !== 4) s.remove(k); // keep torch emitters in world space
      else if (k.visible && !k.parent) s.add(k);
    });
    s.userData.room = r;
    const selected = emblemIndex(r);
    s.userData.emblems.forEach((slot, i) => {
      slot.visible = i === selected;
      if (!slot.children.length) addEmblem(s, i, emblemSources[i]);
    });
  }
}

// ---------- particles ----------
function makePoints(n, size, map, color, opacity, blending = THREE.AdditiveBlending) {
  const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
  const pts = new THREE.Points(geo, new THREE.PointsMaterial({ size, map, color, opacity, transparent: true, depthWrite: false, blending, sizeAttenuation: true }));
  pts.frustumCulled = false; scene.add(pts);
  return { pts, pos: geo.attributes.position, n, v: new Float32Array(n * 3), life: new Float32Array(n) };
}
function cloud(x, y, z, size, life, vx = 0, vy = .4, vz = 0, opacity = .5, color = 0x8a7458) {
  let c = clouds.find(c => c.t >= c.life);
  if (!c) { if (clouds.length > 40) return; const s = sprite(tex.puff, { blend: THREE.NormalBlending, opacity: 0 }); scene.add(s); c = { s }; clouds.push(c); }
  c.s.visible = true; c.s.position.set(x, y, z); c.s.material.color.setHex(color); c.s.material.rotation = Math.random() * 6;
  Object.assign(c, { t: 0, life, size, vx, vy, vz, op: opacity });
}
// A floor slot is reserved on release, including for pebbles still in flight.
// Only ambient debris shares this budget. Collapse pieces keep their own poses.
const FLOOR_LIMIT = 384;
const floorRocks = [], floorBatches = new Map(), collapseRocks = [];
let lastSweepZ = Infinity;
function sweepFloor() {
  if (camera.position.z > lastSweepZ - 1) return;
  lastSweepZ = camera.position.z;
  for (let i = floorRocks.length - 1; i >= 0; i--) {
    const { z, batch, index } = floorRocks[i];
    if (!batch || z <= lastSweepZ + 6) continue;
    const last = --batch.count;
    if (index !== last) {
      batch.instanceMatrix.copyAt(index, batch.instanceMatrix, last);
      const moved = batch.slots[last];
      batch.slots[index] = moved;
      moved.index = index;
      batch.instanceMatrix.needsUpdate = true;
    }
    batch.slots.pop();
    batch.boundingSphere = null;
    batch.visible = last > 0;
    floorRocks.splice(i, 1);
  }
}
function reserveFloor(m, size) {
  sweepFloor();
  const { x, z } = m.position;
  if (floorRocks.length < FLOOR_LIMIT) {
    const slot = { x, z, size };
    floorRocks.push(slot);
    m.userData.slot = slot;
    return;
  }
  // A full floor still gets falling debris. Aim at the nearest covering
  // stone before the fall starts, never evict a visible settled stone.
  let best, distance = Infinity;
  for (const slot of floorRocks) {
    if (!slot.batch) continue;
    const d = (slot.x - x) ** 2 + (slot.z - z) ** 2 + (slot.size < size ? 1 : 0);
    if (d < distance) { best = slot; distance = d; }
  }
  if (best) {
    m.position.set(best.x, m.position.y, best.z);
    const fit = Math.min(1, .7 * best.size / size);
    m.scale.multiplyScalar(fit);
    m.userData.rest *= fit;
  }
}
function settleRock(m) {
  if (m.userData.collapse) { collapseRocks.push(m); return; }
  const slot = m.userData.slot;
  if (slot) {
    let batch = floorBatches.get(m.geometry);
    if (!batch) {
      batch = new THREE.InstancedMesh(m.geometry, mats.rubble, FLOOR_LIMIT);
      batch.count = 0; batch.castShadow = true;
      batch.slots = [];
      floorBatches.set(m.geometry, batch);
      scene.add(batch);
    }
    slot.batch = batch; slot.index = batch.count++;
    batch.slots.push(slot);
    m.updateMatrix();
    batch.setMatrixAt(slot.index, m.matrix);
    batch.instanceMatrix.needsUpdate = true;
    batch.boundingSphere = null;
    batch.visible = true;
  }
  scene.remove(m);
  if (rubblePool.length < 128) rubblePool.push(m);
}
function resetRocks() {
  for (const list of [rocks, collapseRocks]) {
    for (const r of list) {
      scene.remove(r);
      if (!r.userData.settle && rubblePool.length < 128) rubblePool.push(r);
    }
    list.length = 0;
  }
  for (const batch of floorBatches.values()) {
    batch.count = batch.slots.length = 0;
    batch.visible = false; batch.boundingSphere = null;
  }
  floorRocks.length = 0; lastSweepZ = Infinity;
}

function dropRock(x, y, z, s, mesh) {
  const m = mesh || rubblePool.pop() || new THREE.Mesh(G.rocks[0], mats.rubble);
  if (!mesh) m.geometry = G.rocks[(Math.random() * G.rocks.length) | 0];
  if (!mesh) m.scale.set(s * rnd(.8, 1.2), s * rnd(.55, 1.0), s * rnd(.8, 1.2));
  m.position.set(x, y, z); m.rotation.set(rnd(0, 6), rnd(0, 6), rnd(0, 6)); m.castShadow = true;
  m.userData = { vy: -rnd(0, 3), spin: rnd(-3, 3), rest: mesh ? mesh.userData.rest : s * .35, big: !!mesh || s > .7 };
  m.userData.collapse = collapsed || !!mesh;
  if (!m.userData.collapse) reserveFloor(m, s);
  scene.add(m); rocks.push(m);
}

// ---------- explorer ----------
// Surface detail for his outfit and gear, generated in the shader from each surface's own (bind-pose) position,
// since most of the gear has no texture coordinates: a weave and uneven tone for canvas, a fuzzy mottle for felt,
// grain and scuffs for leather, twisted fibres for rope, fine scratches for brass. It bumps the normal (so the
// light catches it), varies the colour and varies the shine, so nothing reads as smooth rubber.
const DETAIL = {    // octave frequencies (per metre), bump, colour variation, roughness range, weave frequency and weight
  canvas:  { f: [9, 26, 70], bump: .32, col: .12, rough: [.8, .97], weave: [0, 0] },
  felt:    { f: [8, 30, 90], bump: .28, col: .1, rough: [.9, 1], weave: [0, 0] },
  leather: { f: [7, 34, 110], bump: .35, col: .18, rough: [.4, .8], weave: [0, 0] },
  rope:    { f: [10, 30, 80], bump: .45, col: .14, rough: [.85, 1], weave: [0, 0] },
  brass:   { f: [5, 20, 120], bump: .12, col: .1, rough: [.22, .55], weave: [0, 0] },
};
function surfaceDetail(mat, kind) {
  const d = DETAIL[kind]; if (!d || mat.userData.detail) return; mat.userData.detail = kind;
  mat.onBeforeCompile = sh => {
    Object.assign(sh.uniforms, { dF: { value: new THREE.Vector3(...d.f) }, dBump: { value: d.bump }, dCol: { value: d.col }, dRough: { value: new THREE.Vector2(...d.rough) }, dWeave: { value: new THREE.Vector2(...d.weave) } });
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vDP;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvDP = position;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', `#include <common>
      varying vec3 vDP; uniform vec3 dF; uniform float dBump, dCol; uniform vec2 dRough, dWeave;
      float dh(vec3 p){ p = fract(p * .3183099 + .1); p *= 17.; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
      float dn(vec3 x){ vec3 i = floor(x), f = fract(x); f = f * f * (3. - 2. * f);
        return mix(mix(mix(dh(i), dh(i + vec3(1,0,0)), f.x), mix(dh(i + vec3(0,1,0)), dh(i + vec3(1,1,0)), f.x), f.y),
                   mix(mix(dh(i + vec3(0,0,1)), dh(i + vec3(1,0,1)), f.x), mix(dh(i + vec3(0,1,1)), dh(i + vec3(1,1,1)), f.x), f.y), f.z); }
      float dHeight(){ vec3 p = vDP; float h = dn(p * dF.x) * .5 + dn(p * dF.y) * .32 + dn(p * dF.z) * .18;
        if (dWeave.y > 0.) h += (sin(p.x * dWeave.x) * sin(p.y * dWeave.x) + sin(p.z * dWeave.x) * sin(p.y * dWeave.x * 1.03)) * .25 * dWeave.y;
        return h; }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
      float dTone = dn(vDP * dF.x * .6) * .7 + dn(vDP * dF.y) * .3; diffuseColor.rgb *= 1. + (dTone - .5) * dCol * 2.;`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
      roughnessFactor = mix(dRough.x, dRough.y, clamp(dn(vDP * dF.y * .5) * 1.2 - .1, 0., 1.)) * (roughnessFactor > .01 ? 1. : 0.) + (roughnessFactor > .01 ? 0. : roughnessFactor);`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
      { float h = dHeight(); vec3 dpx = dFdx(-vViewPosition), dpy = dFdy(-vViewPosition); float hx = dFdx(h), hy = dFdy(h);
        vec3 r1 = cross(dpy, normal), r2 = cross(normal, dpx); float det = dot(dpx, r1);
        vec3 grad = sign(det) * (hx * r1 + hy * r2) * dBump * .06; normal = normalize(abs(det) * normal - grad); }`);
  };
  mat.customProgramCacheKey = () => 'detail-' + kind; mat.needsUpdate = true;
}
const DETAIL_OF = { Canvas: 'canvas', CanvasDark: 'canvas', Bedroll: 'canvas', MI_Peasant: 'canvas', Felt: 'felt', Leather: 'leather', Band: 'leather', Canteen: 'canvas', Rope: 'rope', Brass: 'brass' };
function play(name, { once = false, fade = .18, speed = 1 } = {}) {
  if (current === name || !actions[name]) return;
  const next = actions[name];
  next.reset(); next.timeScale = speed; next.setLoop(once ? THREE.LoopOnce : THREE.LoopRepeat, Infinity); next.clampWhenFinished = once;
  next.fadeIn(fade).play();
  if (actions[current]) actions[current].fadeOut(fade);
  current = name;
}
function finishRun() { const res = runTween.res; runTween = null; room++; placeSegments(); camT.fov = 50; if (!collapsed) play('Idle'); res(); }
const ease = k => k < .5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;

// The pack ships one palette texture: turn the rogue's greens into khaki and his greys into leather.
function recolour(mat) {
  const img = mat.map && mat.map.image; if (!img) return;
  const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
  const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(img, 0, 0);
  const d = g.getImageData(0, 0, c.width, c.height), p = d.data;
  for (let i = 0; i < p.length; i += 4) {
    const r = p[i], gr = p[i + 1], b = p[i + 2], mx = Math.max(r, gr, b), mn = Math.min(r, gr, b), v = mx / 255, s = mx ? (mx - mn) / mx : 0;
    if (s > .25 && gr >= r && gr >= b * .8) { const k = Math.min(1, v * 1.3); p[i] = 30 + 190 * k; p[i + 1] = 24 + 160 * k; p[i + 2] = 14 + 104 * k; }
    else if (s < .2 && v < .9) { const t = Math.min(1, (0.9 - v) / .2); p[i] = r + (34 + 128 * v - r) * t; p[i + 1] = gr + (22 + 88 * v - gr) * t; p[i + 2] = b + (12 + 56 * v - b) * t; }
  }
  g.putImageData(d, 0, 0);
  const t = new THREE.CanvasTexture(c), o = mat.map;
  t.flipY = o.flipY; t.colorSpace = o.colorSpace; t.wrapS = o.wrapS; t.wrapT = o.wrapT; t.magFilter = o.magFilter; t.minFilter = o.minFilter; t.generateMipmaps = o.generateMipmaps;
  mat.map = t; mat.needsUpdate = true;
}

// ---------- public API (used by play.html) ----------
const API = {
  ready: false,
  /** run into the next room; resolves when he has arrived */
  run(ms = 1200) {
    return new Promise(res => {
      facingT = Math.PI; play('Running_A', { speed: 1.25 }); camT.fov = 57; stepT = 0;
      const tw = runTween = { from: heroZ, to: -(room + 1) * ROOM - STAND, t0: simNow, ms, res };
      // frames stop while the tab is in the background; never leave the round waiting on them
      setTimeout(() => { if (runTween === tw) { heroZ = tw.to; finishRun(); } }, ms + 500);
    });
  },
  /** arrive without the run (turbo) */
  jump() { room++; heroZ = -room * ROOM - STAND; camZ = heroZ; placeSegments(); play('Idle'); },
  /** the ceiling comes down on him */
  collapse() {
    collapsed = true; eventT = 0; runTween = null;
    Object.assign(camT, { y: 3.6, z: 5.8, ly: .6, lz: -2.0, fov: 56 });
    play('Hit_B', { once: true, fade: .06 });
    died = false;
    // small rocks all through the room
    for (let i = 0; i < 80; i++) {
      let x = rnd(-1, 1) * (KX - .4), z = heroZ + 5 - rnd(0, 18); const s = rnd(.2, .95);
      if (Math.abs(x) < 1.2 && Math.abs(z - heroZ) < 1.3 && s > .4) x = (x < 0 ? -1 : 1) * rnd(1.3, 2.4);   // do not bury him out of sight
      dropRock(x, HEIGHT + rnd(0, 11), z, s);
    }
    // the big pieces are the tomb's own: painted column drums and broken pieces of the painted walls.
    // Some come down around him, and a pile of them seals the doorway ahead.
    const doorZ = heroZ - (ROOM - STAND) + 1.4;
    const big = [['wall', -1.7, heroZ - 2.2, .12, 0], ['col', 1.9, heroZ + 1.0, .47, .15], ['wall', .4, heroZ - 3.6, .12, .35],
      // across the doorway: two drums side by side, a third in the dip between them, wall pieces propped against the heap
      ['door', -.3, doorZ - .5, .47, .5], ['door', .3, doorZ + .5, .47, .6], ['door', 0, doorZ, 1.25, .8], ['lean', -1.2, doorZ + 1.35, .7, .95], ['lean', 1.3, doorZ + 1.3, .65, 1.05], ['wall', .2, doorZ + 2.4, .12, 1.1]];
    big.forEach(([kind, x, z, rest, delay], i) => {
      let m;
      if (kind === 'col') { m = new THREE.Mesh(G.column, mats.columnRound); m.scale.set(1, rnd(.5, .85), 1); m.rotation.set(rnd(-.12, .12), rnd(0, 3), Math.PI / 2 + rnd(-.1, .1)); }
      else if (kind === 'door') { m = new THREE.Mesh(G.column, mats.columnRound); m.scale.set(1, rnd(1.0, 1.25), 1); m.rotation.set(0, rnd(-.12, .12), Math.PI / 2); }
      else { m = new THREE.Mesh(G.wallBits[i % G.wallBits.length], [mats.walls[i % mats.walls.length], mats.rubble]); m.scale.set(ROOM, HEIGHT, 1); m.rotation.set(kind === 'lean' ? -.75 + rnd(-.1, .1) : -Math.PI / 2 + rnd(-.18, .18), rnd(-.15, .15), kind === 'lean' ? rnd(-.3, .3) : rnd(0, 6)); }
      m.receiveShadow = true; m.userData.rest = rest;
      const lie = m.rotation.clone();
      dropRock(x, HEIGHT + 2 + delay * 22, z, 1, m); m.rotation.copy(lie); m.userData.spin = rnd(-.4, .4); m.userData.settle = lie;
    });
    // dust bursts out of the ceiling straight away
    for (let i = 0; i < 8; i++) cloud(rnd(-3, 3), HEIGHT - rnd(.3, 1.2), heroZ + rnd(-9, 5), rnd(2.5, 4.5), rnd(1.2, 2), 0, -1.6, 0, .5);
  },
  /** he escaped: turns round, cheers, and the gold flies */
  cheer() {
    cheering = true; eventT = 0; facingT = 0; play('Cheer', { fade: .15 });
    Object.assign(camT, { y: 2.2, z: 4.6, ly: 1.35, lz: 0, fov: 46 });
    for (let i = 0; i < 190; i++) {
      const late = i >= 100, m = coinPool.pop() || new THREE.Mesh(G.coin, mats.coin), a = Math.random() * 6.28, sp = late ? rnd(2, 5.6) : rnd(1.2, 4.2);
      m.position.set(Math.cos(a) * .5, rnd(.3, 1.2), heroZ + Math.sin(a) * .5);
      m.rotation.set(rnd(0, 6), rnd(0, 6), rnd(0, 6)); m.scale.setScalar(1.5);
      m.userData = { vx: Math.cos(a) * sp, vy: rnd(6, 12.5), vz: Math.sin(a) * sp, spin: rnd(-12, 12), delay: late ? rnd(.55, 1.3) : rnd(0, .5) };
      m.visible = false; scene.add(m); coins.push(m);
    }
  },
  /** back to the vault entrance for a new round */
  reset() {
    collapsed = false; cheering = false; runTween = null; eventT = 0; nextRumble = 6;
    resetRocks(); trickle = 2;
    for (const c of coins) { scene.remove(c); coinPool.push(c); } coins.length = 0;
    for (const c of clouds) { c.t = c.life; c.s.visible = false; c.s.material.opacity = 0; }
    if (torchObj && torchHome) { torchHome.parent.add(torchObj); torchObj.position.copy(torchHome.p); torchObj.quaternion.copy(torchHome.q); torchObj.scale.copy(torchHome.s); torchObj.userData.rec.base = torchHome.base; torchObj.userData.fire.scale.setScalar(1); }
    torchFall = null; if (heroRoot) heroRoot.position.y = 0; if (loot) loot.visible = false; if (renderer) renderer.toneMappingExposure = .9;
    Object.assign(camT, CAM_HOME); Object.assign(cam, CAM_HOME);
    room = 0; heroZ = -STAND; camZ = heroZ; facing = facingT = Math.PI; placeSegments(); play('Idle', { fade: .01 });
  },
  setHeat(f) { heat = f; },
  /** testing aid: run the scene forward by hand, e.g. when the tab is in the background */
  _view(o, face) { Object.assign(camT, o); Object.assign(cam, o); if (face !== undefined) facing = facingT = face; },
  _advance(s) { for (let t = 0; t < s; t += 1 / 60) step(1 / 60); draw(); },
};

// EffectComposer already calls setSize on every pass. Scale the bloom
// chain there, without first allocating a full-resolution chain.
class VaultBloom extends UnrealBloomPass {
  setSize(width, height) {
    const k = quality.profile === 'LOW' ? .5 : quality.profile === 'MEDIUM' ? .75 : 1;
    super.setSize(Math.ceil(width * k), Math.ceil(height * k));
  }
}

// Pick once at startup to avoid reallocating the HDR target during a round.
// AUTO prioritizes resolution on high-DPI screens. The grade pass resolves
// edges on every device, including those without multisampled half floats.
function vaultSamples(renderer, quality, dpr) {
  if (!renderer.capabilities.isWebGL2) return 0;
  if (!quality.ultra && (quality.profile !== 'HIGH' || (quality.auto && dpr > 1))) return 0;
  const gl = renderer.getContext();
  const counts = gl.getInternalformatParameter(gl.RENDERBUFFER, gl.RGBA16F, gl.SAMPLES);
  return counts?.includes(4) ? 4 : 0;
}

let quality, lastWidth, lastHeight, lastRatio, lastProfile, resizePending = false;
function resize() {
  const r = frame.getBoundingClientRect(); if (!r.width || !r.height) return;
  // Keep oversized and rotated buffers inside hardware limits.
  const limit = renderer.capabilities?.maxTextureSize || 8192;
  const ratio = Math.min(quality.ratio(devicePixelRatio || 1), limit / Math.max(r.width,r.height),
    Math.sqrt((quality.ultra ? 16777216 : 9000000) / (r.width*r.height)));
  const resized = lastWidth !== r.width || lastHeight !== r.height || lastRatio !== ratio;
  if (!resized && lastProfile === quality.profile) return;
  lastProfile = quality.profile;
  lastWidth = r.width; lastHeight = r.height; lastRatio = ratio;
  if (resized) renderer.setDrawingBufferSize(r.width, r.height, ratio);
  if (composer) {
    // Composer uses physical sizes at a fixed pixel ratio of one.
    if (resized) composer.setSize(canvas.width, canvas.height);
    else bloom.setSize(canvas.width, canvas.height);
    grade.uniforms.aspect.value = r.width / r.height;
    grade.uniforms.texel.value.set(1 / Math.max(1, canvas.width), 1 / Math.max(1, canvas.height));
  }
  motes.pts.geometry.setDrawRange(0, quality.profile === 'LOW' ? 160 : motes.n);
  canvas.dataset.quality = quality.profile;
  camera.aspect = r.width / r.height;
  // an upright phone sees a narrow slice of the corridor, so open the lens up to keep the walls and statues in view
  fovK = camera.aspect < 1 ? Math.min(1.5, 1 + (1 - camera.aspect) * .9) : 1;
  camera.fov = cam.fov * fovK;
  frameAboveDock();
}
let fovK = 1, viewLift = 0;
// Slide the picture up by part of what the bet dock covers, so the explorer's feet stay above it. Measured
// between rounds, when the dock is tallest, and kept through the round so the view does not jump.
function frameAboveDock() {
  const r = frame.getBoundingClientRect(), dock = document.getElementById('dock');
  if (!r.height) return;
  if (dock && !document.getElementById('frame')?.classList.contains('playing')) {
    const cover = r.bottom - dock.getBoundingClientRect().top;
    viewLift = Math.max(0, Math.min(cover - r.height * .18, r.height * .14));
  }
  if (viewLift > 0) camera.setViewOffset(r.width, r.height, 0, viewLift, r.width, r.height); else camera.clearViewOffset();
  camera.updateProjectionMatrix();
}

let lost = false, idleTime = 0, initialFrames = 0, initialTime = 0, peak = 0;
function resetSampling() {
  quality.reset();
  initialFrames = initialTime = peak = idleTime = 0;
}
function tick(now = performance.now()) {
  requestAnimationFrame(tick);
  const raw = clock.getDelta();
  if (document.hidden || lost) return;
  if (resizePending) { resizePending = false; resize(); resetSampling(); }
  const loader = document.getElementById('loader');
  if (loader && !loader.classList.contains('out')) return;
  if (quality.auto && initialFrames < 24 && !loader && raw > 0 && raw <= .25) {
    peak = Math.max(peak, raw); initialTime += raw;
    if (++initialFrames === 24) {
      // Discard one isolated first-use stall, retaining sustained pressure.
      quality.calibrate((initialTime - peak) * 1000 / (initialFrames - 1), devicePixelRatio);
      resize();
    }
  }
  const idle = !runTween && !collapsed && !cheering && !frame.classList.contains('playing');
  if (idle && (quality.auto ? initialFrames >= 24 : quality.profile === 'LOW')) {
    idleTime += raw;
    if (idleTime < .032) return;
    step(Math.min(idleTime, .05), Math.min(idleTime, 1)); idleTime = 0;
  } else {
    idleTime = 0;
    if (!loader && initialFrames >= 24 && quality.sample(raw * 1000, now, devicePixelRatio)) resize();
    step(Math.min(raw, .05), Math.min(raw, 1));
  }
  draw();
}
// one step of the whole scene; time is the scene's own clock so it can also be stepped by hand (API._advance)
function step(dt, real = dt) {
  // the run keeps real time even when frames are slow, so a round never drags
  simNow += real * 1000; const now = simNow;
  eventT += dt;
  if (collapsed && !died && eventT > .5) {
    died = true; play('Death_A', { once: true, fade: .12 });
    if (torchObj) { scene.attach(torchObj); torchFall = { vx: rnd(-.9, .9), vy: 1.2, vz: -1.4 }; torchObj.userData.rec.base = 5; torchObj.userData.fire.scale.setScalar(.5); }
  }
  if (torchFall && !torchFall.done) {            // the torch drops, bounces once and gutters on the floor
    const f = torchFall, o = torchObj; f.vy -= 22 * dt; o.position.x += f.vx * dt; o.position.y += f.vy * dt; o.position.z += f.vz * dt; o.quaternion.slerp(LIE, Math.min(1, dt * 7));
    if (o.position.y <= .07) { o.position.y = .07; if (Math.abs(f.vy) > 1.6) { f.vy *= -.28; f.vx *= .5; f.vz *= .5; } else { f.done = true; o.quaternion.copy(LIE); } }
  }

  const running = !!runTween;
  if (runTween) {
    const k = Math.min(1, (now - runTween.t0) / runTween.ms);
    heroZ = runTween.from + (runTween.to - runTween.from) * ease(k);
    stepT -= dt; if (stepT <= 0) { stepT = .17; cloud(rnd(-.2, .2), .15, heroZ + .4, rnd(.5, .8), .55, 0, .5, 1.2, .28, 0xa89070); }
    if (k >= 1) finishRun();
  }
  heroRoot.position.z = heroZ;
  facing += (facingT - facing) * Math.min(1, dt * 9); heroRoot.rotation.y = facing;
  if (carry) { carryW += ((current === 'Idle' || current === 'Running_A' ? 1 : 0) - carryW) * Math.min(1, dt * 9); carry.setEffectiveWeight(carryW); }
  mixer.update(dt);

  // chase camera: he pulls ahead, the camera catches up
  camZ += (heroZ - camZ) * (1 - Math.exp(-dt * 3.0));
  if (!running && Math.abs(heroZ - camZ) < .0001) camZ = heroZ;
  const ck = 1 - Math.exp(-dt * 2.6); for (const p in cam) cam[p] += (camT[p] - cam[p]) * ck;
  if (Math.abs(camera.fov - cam.fov * fovK) > .01) { camera.fov = cam.fov * fovK; camera.updateProjectionMatrix(); }
  // Depth increases falling debris and dust without moving the camera.
  if (heat > .3 && !collapsed && !cheering) { nextRumble -= dt; if (nextRumble <= 0) { nextRumble = rnd(4, 9) - heat * 2.5; for (let i = 0; i < 3; i++) dropRock(rnd(-1, 1) * (KX - .6), HEIGHT, heroZ - rnd(1.5, 8), rnd(.08, .2)); cloud(rnd(-2, 2), HEIGHT - .5, heroZ - rnd(1, 7), 1.6, 1.3, 0, -1.2, 0, .3); } }
  if (heat > .06 && !collapsed && !cheering) {
    trickle -= dt;
    if (trickle <= 0) {
      trickle = rnd(.5, 1.6) / (.35 + heat * 2.2);
      const x = rnd(-1, 1) * (KX - .5), z = heroZ - rnd(-3, 10);
      for (let i = 0, n = 1 + ((heat * 3) | 0); i < n; i++) dropRock(x + rnd(-.3, .3), HEIGHT - .1 + rnd(0, .6), z + rnd(-.3, .3), rnd(.035, .07 + heat * .09));
      cloud(x, HEIGHT - .4, z, rnd(.5, .9) + heat * .6, rnd(1.1, 1.7), 0, -2.4, 0, .16 + heat * .22);          // a puff where it breaks loose
      if (window.AUDIO) setTimeout(() => window.AUDIO.pebble(heat > .6 && Math.random() < .3), 520);   // it takes about half a second to reach the floor
      if (heat > .45 && Math.random() < .5) cloud(x, HEIGHT - 1.6, z, .5 + heat * .5, 1.4, 0, -3.2, 0, .14 + heat * .14);   // and a thread of dust after it
    }
  }
  const bob = running ? Math.sin(now * .021) * .05 : 0, orbit = cheering ? Math.sin(eventT * .7) * .9 : 0;
  camera.position.set(cam.x + orbit, cam.y + bob, camZ + cam.z);
  camera.lookAt(cam.lx, cam.ly, camZ + cam.lz);

  // key light with the only real shadow: it follows him
  key.position.set(1.6, HEIGHT - .5, heroZ + 3.2); keyTarget.position.set(0, .6, heroZ - .6);
  key.intensity = collapsed ? 34 : 26;                 // he stands in his own pool of light
  winLight.position.set(0, 2.4, heroZ + 1.6);
  winLight.intensity += ((cheering ? 30 + 10 * Math.sin(now * .012) : 0) - winLight.intensity) * Math.min(1, dt * 5);
  farGlow.position.set(0, 2.6, camZ - 33); farGlow.material.opacity = collapsed ? Math.max(0, .75 - eventT) : .75 - heat * .3;

  // mood: cool and still at the entrance, hot and dusty the deeper he goes; choking dust when it falls
  C1.setHex(0x0f3436).lerp(C2.setHex(0x4a140a), heat);   // the depths ahead dissolve into dark teal haze; danger still turns it red          // warm amber haze, turning blood-red as the danger grows
  if (collapsed) C1.lerp(C2.setHex(0x4a3a27), Math.min(1, eventT * 1.4));
  scene.fog.color.copy(C1); scene.background.copy(C1);
  const fogNear = collapsed ? Math.max(4, 12 - eventT * 8) : 12, fogFar = collapsed ? Math.max(20, 34 - eventT * 10) : 34 - heat * 4;   // clear in the room he stands in; the haze starts past it   // the way ahead half seen in the haze
  scene.fog.near = fogNear; scene.fog.far = fogFar;
  eyeMat.color.setHex(0x40ffd8).lerp(C2.setHex(0xff3a18), heat); if (collapsed) eyeMat.color.setHex(0xff2a10);
  const dim = collapsed ? Math.max(.7, 1 - eventT * .6) : 1;
  C1.setHex(0xffa26a).lerp(C2.setHex(0xff6a34), collapsed ? .6 : heat * .8);   // wall fires: orange, not yellow
  for (const f of flames) {
    // torch flicker: smooth waves that get livelier with depth. No frame-by-frame random jump, which strobed the light
    // on the walls beside each torch; that is kept for the collapse alone.
    const n = .82 + .18 * Math.sin(now * .013 + f.seed) + .10 * Math.sin(now * .031 + f.seed * 3) + Math.sin(now * .043 + f.seed * 5) * Math.sin(now * .0171 + f.seed * 2) * (.06 + heat * .08) + (collapsed ? (Math.random() - .5) * .5 : 0);
    f.flame.scale.set(f.sx * (.9 + n * .15), f.sy * n, 1); f.halo.material.opacity = .17 * n * dim;
    if (f.upright) { f.upright.parent.getWorldQuaternion(Q); f.upright.quaternion.copy(Q.invert()); }
    for (const t of f.tongues) {
      t.ph += dt * t.rate * (1 + heat * .4); const k = t.ph % 1, sway = k * f.size * (running && f.upright ? .5 : .2);
      t.s.position.set(Math.sin(t.ph * 5 + t.seed) * sway, f.y + k * f.size * .55, Math.cos(t.ph * 4.3 + t.seed) * sway + (running && f.upright ? k * f.size * .5 : 0));
      const sc = f.size * (1.05 - k * .6); t.s.scale.set(.42 * sc, 1.0 * sc, 1); t.s.material.opacity = Math.pow(Math.sin(k * Math.PI), .8) * .55 * dim;
    }
    if (f.light) { f.light.intensity = f.base * n * dim; if (f.wall) f.light.color.copy(C1); }
  }
  for (const g of glints) {
    if (!g.s.parent?.visible) continue;
    const k = Math.pow(Math.max(0, Math.sin(now * g.rate + g.seed)), 14);
    g.s.visible = k > 0; g.s.material.opacity = k * .95; g.s.scale.setScalar(g.size * (.5 + k * .7)); g.s.material.rotation = now * .0004 + g.seed;
  }

  for (const m of mists) { const u = m.userData; m.position.x = u.x0 + Math.sin(now * .0002 * u.sp * 3 + u.ph) * .8; m.material.rotation = Math.sin(now * .0001 + u.ph) * .2;
    u.op0 = u.op0 ?? m.material.opacity; m.getWorldPosition(V); m.material.opacity = u.op0 * THREE.MathUtils.smoothstep(camZ - V.z, 11, 17); m.visible = m.material.opacity > 0; }   // only in the rooms ahead
  // dust motes drifting in the torchlight (they wrap around the camera, so there are always some)
  { const p = motes.pos.array, v = motes.v;
    for (let i = 0; i < motes.pts.geometry.drawRange.count; i++) { const j = i * 3;
      p[j] += (v[j] + Math.sin(now * .0006 + i) * .08) * dt; p[j + 1] += (v[j + 1] + Math.cos(now * .0005 + i * 1.7) * .06) * dt; p[j + 2] += v[j + 2] * dt;
      if (p[j + 1] > HEIGHT - .2) p[j + 1] = .2; if (p[j + 1] < .1) p[j + 1] = HEIGHT - .3;
      if (p[j + 2] > camZ + 9) p[j + 2] -= 32; else if (p[j + 2] < camZ - 23) p[j + 2] += 32;
    } motes.pos.needsUpdate = true; motes.pts.material.opacity = collapsed ? .9 : .55 + heat * .25; }
  // embers rising from the torches
  { const p = embers.pos.array, v = embers.v, L = embers.life;
    for (let i = 0; i < embers.n; i++) { const j = i * 3; L[i] -= dt;
      if (L[i] <= 0) { const f = flames[(Math.random() * flames.length) | 0]; f.flame.getWorldPosition(V); if (Math.abs(V.z - camZ) > 30) { p[j + 1] = -99; L[i] = rnd(.1, .5); continue; }
        p[j] = V.x + rnd(-.1, .1); p[j + 1] = V.y + .1; p[j + 2] = V.z + rnd(-.1, .1); v[j] = rnd(-.25, .25); v[j + 1] = rnd(.7, 1.9); v[j + 2] = rnd(-.25, .25); L[i] = rnd(.7, 1.9); }
      p[j] += (v[j] + Math.sin(now * .004 + i) * .3) * dt; p[j + 1] += v[j + 1] * dt; p[j + 2] += v[j + 2] * dt;
    } embers.pos.needsUpdate = true; }
  // grit sifting from the ceiling when the vault is restless
  { const p = grit.pos.array, v = grit.v, active = collapsed ? grit.n : Math.floor(grit.n * Math.min(1, heat * 1.1));
    for (let i = 0; i < grit.n; i++) { const j = i * 3;
      if (p[j + 1] > 0) { p[j + 1] -= v[j + 1] * dt; }
      else if (i < active && Math.random() < dt * (collapsed ? 6 : 1.2)) { p[j] = rnd(-1, 1) * (KX - .3); p[j + 1] = HEIGHT - .1; p[j + 2] = heroZ + rnd(-10, 6); v[j + 1] = rnd(5, 9); }
      else p[j + 1] = -99;
    } grit.pos.needsUpdate = true; }
  // dust clouds and footstep puffs
  for (const c of clouds) { if (c.t >= c.life) continue; c.t += dt; const k = c.t / c.life;
    c.s.position.x += c.vx * dt; c.s.position.y += c.vy * dt; c.s.position.z += c.vz * dt; c.vy *= 1 - dt * 1.5;
    c.s.visible = k < 1; c.s.scale.setScalar(c.size * (.5 + k * 1.3)); c.s.material.opacity = k >= 1 ? 0 : c.op * Math.sin(Math.min(1, k * 4) * Math.PI / 2) * (1 - k); }
  // the dust wave that rolls up the corridor at him a moment after the ceiling goes
  if (collapsed && eventT > .35 && eventT < 1.5 && Math.random() < dt * 22) cloud(rnd(-3, 3), rnd(.4, 3.4), heroZ - rnd(2, 8), rnd(4, 7), rnd(1.6, 2.6), rnd(-.3, .3), .5, rnd(5, 9), .55);

  for (let i = rocks.length - 1; i >= 0; i--) {
    const r = rocks[i], u = r.userData;
    u.vy -= 26 * dt; r.position.y += u.vy * dt; r.rotation.x += u.spin * dt; r.rotation.z += u.spin * .6 * dt;
    if (r.position.y <= u.rest) {
      r.position.y = u.rest;
      if (Math.abs(u.vy) > 3) { if (u.big) cloud(r.position.x, u.rest + .4, r.position.z, u.settle ? 4 : 2, 1.5, rnd(-.6, .6), 1.2, rnd(-.4, .8), .5); u.vy *= u.settle ? -.08 : -.22; if (u.settle) { r.rotation.copy(u.settle); u.spin = 0; } }
      else { u.done = true; rocks.splice(i, 1); settleRock(r); }
    }
  }
  for (const c of coins) {
    const u = c.userData; if (u.done) continue;
    if (u.delay > 0) { u.delay -= dt; if (u.delay <= 0) c.visible = true; continue; }
    u.vy -= 22 * dt; c.position.x += u.vx * dt; c.position.y += u.vy * dt; c.position.z += u.vz * dt; c.rotation.x += u.spin * dt; c.rotation.y += u.spin * .7 * dt;
    if (Math.abs(c.position.x) > KX - .2) { c.position.x = Math.sign(c.position.x) * (KX - .2); u.vx *= -.4; }
    if (c.position.y <= .05) { c.position.y = .05; if (Math.abs(u.vy) > 2.5) { u.vy *= -.38; u.vx *= .6; u.vz *= .6; u.spin *= .5; } else { u.done = true; c.rotation.set(rnd(-.08, .08), rnd(0, 6), rnd(-.08, .08)); } }
  }
}

function prepareChest(chests) {
  const closed = chests.scene.getObjectByName('Null_1'), open = chests.scene.getObjectByName('Null_2');
  if (open && closed) { CHEST.closed = chestFrom(closed); CHEST.open = chestFrom(open); CHEST.top = new THREE.Box3().setFromObject(CHEST.closed).max.y * .78; }
}
function prepareCoffin(sarcGltf) {
  if (sarcGltf) {      // lie it along z, SARC.L long, base on the ground, centred
    const o = sarcGltf.scene, b = new THREE.Box3().setFromObject(o), sz = b.getSize(new THREE.Vector3());
    if (sz.x > sz.z) o.rotation.y = Math.PI / 2;
    const w = new THREE.Group(); w.add(o); b.setFromObject(w); const k = SARC.L / Math.max(sz.x, sz.z); w.scale.setScalar(k); b.setFromObject(w);
    const ctr = b.getCenter(new THREE.Vector3()); w.position.set(-ctr.x, -b.min.y, -ctr.z);
    w.traverse(m => { if (m.isMesh) { m.castShadow = m.receiveShadow = true; m.material.roughness = .75; } });
    SARC.src = new THREE.Group(); SARC.src.add(w);
  }
}
function spareFrame() {
  return new Promise(resolve => window.requestIdleCallback
    ? requestIdleCallback(() => resolve(), { timeout: 400 }) : setTimeout(resolve, 16));
}
const startup = new AbortController(), { signal } = startup;
document.addEventListener('scene3d-cancel', () => {
  if (!API.ready && !signal.aborted) { startup.abort(); renderer?.dispose(); }
}, { once: true });
const G = {};
async function init() {
  const mode = new URLSearchParams(location.search).get('quality')?.toUpperCase();
  if (mode === 'EMERGENCY') { document.dispatchEvent(new Event('scene3d-failed')); return; }
  if (frame.dataset.fallback) return;
  // Geometry is drawn offscreen. Canvas MSAA only multisamples the final
  // fullscreen triangle, so spend that bandwidth on resolving scene edges.
  renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
  const loader = new GLTFLoader();
  const report = detail => document.dispatchEvent(new CustomEvent('scene3d-progress', { detail }));
  const assets = new VaultLoader(report, signal);
  const retry = () => assets.retry();
  document.addEventListener('scene3d-retry', retry, { signal });
  const packed = new Set(['anubis','sarcophagus','Moves','Explorer.web','traveler','chest','horus','uraeus'].map(k => k + '.glb'));
  // Lossless WebP variants. Keep the previous byte-exact packs and original
  // models available if the browser cannot decode an extension or pack.
  const compact = new Set(['torch','udjat','pillar','brazier-snake'].map(k => k + '.glb'));
  function model(path, options) {
    const k = path.split('/').pop() + '.glb', url = 'art/3d/' + path + '.glb';
    const urls = [];
    if (window.DecompressionStream) {
      if (compact.has(k)) urls.push(url + '.compact?v=1');
      if (packed.has(k)) urls.push(url + '.bin?v=1');
    }
    urls.push(url);
    return assets.load(path, urls, async (blob, variant) => {
      if (options?.background) await spareFrame();
      const body = variant === url ? blob : new Response(blob.stream().pipeThrough(new DecompressionStream('gzip')));
      return loader.parseAsync(await body.arrayBuffer(), url.slice(0, -k.length));
    }, options);
  }
  const packChoice = new URLSearchParams(location.search).get('pack') || 'traveler';
  const required = { required: true };
  const moves = model('explorer/Moves', required), explorer = model('explorer/Explorer.web', required);
  const walls = Promise.all(['wall-hieroglyphs.jpg','wall-hieroglyphs-normal.jpg'].map(name =>
    assets.load(name, ['art/textures/' + name], async blob => {
      const url = URL.createObjectURL(blob);
      try { return await new THREE.TextureLoader().loadAsync(url); }
      finally { URL.revokeObjectURL(url); }
    })));
  const core = Promise.all([moves, explorer]);
  // Start the substitute as soon as the main statue variants fail.
  const guardian = model('anubis/anubis').then(async anubis => ({
    anubis, statueBody: anubis ? null : await model('explorer/StatueBody.web')
  }));
  const entrance = Promise.all([
    packChoice === 'traveler' ? model('backpack/traveler') : null,
    guardian, model('pottery/vases'), model('torch/torch'), model('brazier/brazier-snake'),
    model('column/pillar'),
    ...EMBLEM_NAMES.slice(0, 2).map(name => model('emblems/' + name, required))
  ]);
  // Turbo can reach either lintel immediately. Queue them last and overlap
  // with scene construction, but require both before the first playable draw.
  const upcoming = Promise.all(EMBLEM_NAMES.slice(2).map(name =>
    model('emblems/' + name, { required: true, firstResponseMs: 800 })));
  upcoming.catch(() => {}); // cancellation while constructing the foreground
  // A user can select 2D while the font or procedural textures are still being prepared.
  const models = Promise.all([core, entrance]);
  models.catch(() => {}); walls.catch(() => {});
  core.then(() => {
    if (!signal.aborted) document.dispatchEvent(new Event('scene3d-core'));
  }, () => {});
  await loadHieroglyphs();
  signal.throwIfAborted();
  quality = new Quality(mode, { limit: renderer.capabilities.maxTextureSize, pixels: innerWidth * innerHeight,
    cores: navigator.hardwareConcurrency, memory: navigator.deviceMemory, dpr: devicePixelRatio || 1 });
  canvas.addEventListener('webglcontextlost', e => {
    e.preventDefault(); lost = true;
    releaseLostTargets();
    if (API.ready) document.dispatchEvent(new Event('scene3d-lost'));
  }, { signal });
  canvas.addEventListener('webglcontextrestored', () => {
    lost = false; resetSampling(); clock.getDelta();
    if (tex.env) {
      const old = tex.env;
      tex.env = torchlitEnvironment();
      const restore = m => { if (m?.envMap === old) { m.envMap = tex.env; m.needsUpdate = true; } };
      const visit = o => Array.isArray(o.material) ? o.material.forEach(restore) : restore(o.material);
      scene.traverse(visit);
      for (const s of segs) for (const k of s.userData.kits) k.traverse(visit);
      Object.values(mats).flat().forEach(restore);
    }
    if (API.ready) {
      resize(); draw();
      document.dispatchEvent(new Event('scene3d-restored'));
    }
  }, { signal });
  document.addEventListener('visibilitychange', () => { clock.getDelta(); resetSampling(); }, { signal });
  renderer.outputColorSpace = THREE.SRGBColorSpace; renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = .9;
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  scene = new THREE.Scene();
  // A recomposed identity root forces every static descendant to multiply
  // its world matrix every frame. Children still update normally.
  scene.matrixAutoUpdate = false;
  scene.background = new THREE.Color(0x0f3436); scene.fog = new THREE.Fog(0x0f3436, 12, 34);
  camera = new THREE.PerspectiveCamera(50, 16 / 9, .1, 36); clock = new THREE.Clock();
  try {
    const msaa = new THREE.WebGLRenderTarget(1, 1, {
      type: THREE.HalfFloatType, samples: vaultSamples(renderer, quality, devicePixelRatio)
    });
    composer = new EffectComposer(renderer, msaa); composer.addPass(new RenderPass(scene, camera));
    bloom = new VaultBloom(new THREE.Vector2(512, 512), .45, .55, 1.7); composer.addPass(bloom);
    // Grade directly to the screen, avoiding a second full-size HDR write/read.
    grade = new ShaderPass(GradeShader);
    grade.needsSwap = false;
    composer.addPass(grade);
  } catch (e) { console.warn('post-processing unavailable', e); composer = null; }
  scene.add(new THREE.HemisphereLight(0xece4dc, 0x5a3c2c, .17));             // warm fill: shadows stay readable, the edges sink into gloom
  rim = new THREE.DirectionalLight(0xffc880, 2.0); rim.position.set(-2, 5, -8); scene.add(rim, rim.target);   // warm golden rim light from ahead: backlights him, the statues and the props

  // key light: warm, from above and behind the camera, and the one light that casts shadows
  key = new THREE.SpotLight(0xffe4c8, 42, 22, .42, .6, 1.4);   // a tighter pool on the explorer; ULTRA adds dynamic shadows
  key.castShadow = quality.ultra;
  key.shadow.mapSize.set(1024, 1024); key.shadow.camera.near = 1; key.shadow.camera.far = 20; key.shadow.bias = -.0015; key.shadow.normalBias = .03; key.shadow.radius = 9;
  keyTarget = new THREE.Object3D(); key.target = keyTarget; scene.add(key, keyTarget);
  winLight = new THREE.PointLight(0xffd870, 0, 14, 1.6); scene.add(winLight);

  tex.flame = radialTexture([[0, 'rgba(255,244,200,1)'], [.25, 'rgba(255,170,60,.9)'], [.6, 'rgba(255,90,20,.25)'], [1, 'rgba(255,60,0,0)']], 128, .6);
  tex.halo = radialTexture([[0, 'rgba(255,170,80,.9)'], [.4, 'rgba(255,120,40,.3)'], [1, 'rgba(255,90,20,0)']]);
  tex.goldGlow = radialTexture([[0, 'rgba(255,205,110,.9)'], [.5, 'rgba(255,170,60,.25)'], [1, 'rgba(255,150,40,0)']]);
  tex.dot = radialTexture([[0, 'rgba(255,255,255,1)'], [.4, 'rgba(255,255,255,.5)'], [1, 'rgba(255,255,255,0)']], 32);
  tex.puff = radialTexture([[0, 'rgba(255,255,255,.95)'], [.45, 'rgba(255,255,255,.5)'], [1, 'rgba(255,255,255,0)']]);
  tex.far = radialTexture([[0, 'rgba(110,200,196,.7)'], [.35, 'rgba(40,120,120,.32)'], [1, 'rgba(10,50,52,0)']]);     // firelight from the rooms ahead
  tex.glint = glintTexture(); tex.shaft = shaftTexture(); tex.tongue = tongueTexture();

  const wallTex = stoneTexture('wall'); wallTex.repeat.set(3, 1.5);
  const floorTex = stoneTexture('floor'); floorTex.repeat.set(1.5, 3);
  const runTex = stoneTexture('floor'); runTex.repeat.set(.5, 3);
  const pilTex = stoneTexture('wall'); pilTex.repeat.set(.5, 1);
  const slabTex = stoneTexture('floor'); slabTex.repeat.set(.5, .5);
  const starTex = starCeilingTexture(); starTex.repeat.set(2, 4); tex.wallBump = wallBumpTexture();
  const flag = flagstoneTextures(); flag.map.repeat.set(1.5, 3); flag.bump.repeat.set(1.5, 3);
  const std = (o) => new THREE.MeshStandardMaterial({ roughness: .92, metalness: 0, ...o });
  mats = {
    wall: std({ map: wallTex, bumpMap: wallTex, bumpScale: 2.2 }), floor: std({ map: flag.map, bumpMap: flag.bump, bumpScale: 2.0, roughness: .85, color: 0x86705a }),   // matte stone, deep and warm, so the lit walls and gold stand out
    runner: std({ map: runTex, bumpMap: runTex, bumpScale: 1.5, color: 0xffe2b0, roughness: .7 }),
    ceil: (() => { const mr = goldLeaf(starTex.image, .85); mr.repeat.copy(starTex.repeat); return std({ map: starTex, roughnessMap: mr, metalnessMap: mr, roughness: 1, metalness: 1, emissive: 0xffffff, emissiveMap: starTex, emissiveIntensity: .1 }); })(), beam: std({ map: pilTex, color: 0x8a7a66 }),
    pillar: std({ map: pilTex, bumpMap: pilTex, bumpScale: 2, color: 0xe2d2b0 }), stone: std({ color: 0x9c8a68, roughness: .85 }),
    slab: std({ map: slabTex, bumpMap: slabTex, bumpScale: 2, color: 0xbfae90 }),
    trim: std({ color: 0x8a5a2a, roughness: .7 }), metal: std({ color: 0x4a2f18, roughness: .6, metalness: .3 }),
    wood: std({ color: 0x5a3519, roughness: .8 }), clay: std({ color: 0xa25a32, roughness: .75, side: THREE.DoubleSide }), clay2: std({ color: 0x3f6f78, roughness: .6, side: THREE.DoubleSide }),
    vine: std({ color: 0x2a1d12, roughness: 1 }), rock: std({ color: 0xa88e68, flatShading: true }),
    heap: new THREE.MeshStandardMaterial({ color: 0xe9a92e, metalness: 1, roughness: .38 }), heapCore: new THREE.MeshStandardMaterial({ color: 0x4a3010, metalness: .7, roughness: .7 }),
    gold: new THREE.MeshStandardMaterial({ color: 0xf5c25a, metalness: 1, roughness: .3 }),
    coin: new THREE.MeshStandardMaterial({ color: 0xf8cf62, metalness: 1, roughness: .36 }), coinPile: new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: 1, roughness: .4 }),     // each coin brings its own shade
  };
  { const { map } = paintedStone(), nrm = normalFromHeight(stoneHeight(512, 512, .8), 512, 512, 14); map.repeat.set(.6, .6); nrm.repeat.set(.6, .6);   // painted blocks, real stone grain
    mats.slab = std({ map, normalMap: nrm, normalScale: new THREE.Vector2(.7, .7), roughness: .4, vertexColors: true, color: 0xe2c4a4 });   // polished stone, a little short of glossy
    mats.grout = std({ color: 0x8a5630, roughness: 1 }); }        // warm, light mortar: soft joints, not black lines
  { // the walls' own texture (art/textures/wall-hieroglyphs.jpg): gilded stone carved with rows of hieroglyphs,
    // one image per room wall, with a relief map made from it so the carving catches the torchlight
    const [map, nrm] = await walls;
    signal.throwIfAborted();
    if (map && nrm) {
      map.colorSpace = THREE.SRGBColorSpace; for (const t of [map, nrm]) { t.anisotropy = 8; t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping; }
      const m = std({ map, normalMap: nrm, normalScale: new THREE.Vector2(1.4, 1.4), roughness: .55, metalness: .35, color: 0x5e5246 });
      mats.walls = [m, m, m, m];
    } else mats.walls = [0, 1, 2, 3].map(() => { const { map, nrm } = carvedWall(); return std({ map, normalMap: nrm, normalScale: new THREE.Vector2(1.2, 1.2), roughness: .88 }); });   // fallback: generated carved walls
  }
  { // the architecture in polished black granite inlaid with gold leaf, like the guardians
    const col = graniteColumnCanvas(), lin = graniteLintelCanvas();
    const grain = normalFromHeight(stoneHeight(256, 256, .5), 256, 256, 14); grain.repeat.set(2, 3);
    const lux = (c, rough, rx = 1, ry = 1) => { const map = finish(c), mr = goldLeaf(c, rough); map.repeat.set(rx, ry); mr.repeat.set(rx, ry);
      return new THREE.MeshStandardMaterial({ map, roughnessMap: mr, metalnessMap: mr, roughness: 1, metalness: 1, normalMap: grain, normalScale: new THREE.Vector2(.9, .9) }); };
    mats.column = lux(col, .72); mats.lintel = lux(lin, .72);
    // the doorway jambs are far wider than a pilaster and the lintel spans the whole hall: repeat their panels at the
    // texture's own proportions instead of stretching them (column panel 1:4, lintel 4:1)
    const jw = HALF_W - DOOR, cols = Math.max(1, Math.round(jw / (4.7 / 4))), spans = Math.max(1, Math.round((HALF_W * 2) / ((HEIGHT - 4.7) * 4)));
    mats.jamb = lux(col, .72, cols, 1); mats.lintel = lux(lin, .72, spans, 1);              // honed, not polished
    mats.papyrus = lux(col, .72, 2, 1); mats.marble = lux(marbleCanvas(), .5, 2, 1); mats.marble.normalMap = null;   // polished: a fine bump under a gloss only sparkles as the camera moves       // polished black marble, veined with gold                        // the glyph column twice round the shaft: one faces the corridor
    mats.capital = lux(capitalCanvas(), .68); mats.capital.normalMap = null; mats.binding = lux(bindingCanvas(), .68, 1, 6);
    const gr = document.createElement('canvas'); gr.width = gr.height = 256; granite(gr.getContext('2d'), 256, 256);
    mats.pillar = lux(gr, .78);
  }
  const woodTex = woodTexture(), ragTex = ragTexture(); ragTex.repeat.set(2, 1);
  Object.assign(mats, { wood: std({ map: woodTex, roughness: .7 }), rag: std({ map: ragTex, roughness: 1, emissive: 0xff5a10, emissiveMap: ragTex, emissiveIntensity: 1.6 }),
    leather: std({ color: 0x3d2412, roughness: .6 }), leatherDark: std({ color: 0x1f1208, roughness: .7 }), cord: std({ color: 0x8a7446, roughness: .95 }),
    brass: new THREE.MeshStandardMaterial({ color: 0xb58d3c, metalness: .9, roughness: .35 }) });
  const carved = carvedStoneTexture(); carved.repeat.set(3, 3); const nemesTex = stripeTexture('#1b3166', '#c2922c', 8); nemesTex.repeat.set(1, 3); const collarTex = stripeTexture('#1b3166', '#c2922c', 6, true); collarTex.repeat.set(1, 1);
  Object.assign(mats, { statue: std({ map: carved, bumpMap: carved, bumpScale: .6, roughness: .78, color: 0xd8c4a0 }), throne: std({ map: carved, bumpMap: carved, bumpScale: .6, roughness: .82, color: 0xc4b08c }),
    linen: std({ map: carved, roughness: .9, color: 0xf2ead6 }), nemes: std({ map: nemesTex, roughness: .6 }), nemes2: std({ map: nemesTex, roughness: .6, side: THREE.DoubleSide }), collar: std({ map: collarTex, roughness: .5, metalness: .3, side: THREE.DoubleSide }),
    bronze: new THREE.MeshStandardMaterial({ color: 0x8a5a26, metalness: .85, roughness: .42 }), iron: new THREE.MeshStandardMaterial({ color: 0x2b2724, metalness: .7, roughness: .55, side: THREE.DoubleSide }), coal: new THREE.MeshStandardMaterial({ color: 0x1a0c05, emissive: 0xff4a0a, emissiveIntensity: 1.4, roughness: 1 }) });
  const sandTex = sandTexture(); sandTex.repeat.set(1, 3);
  Object.assign(mats, { clay: std({ map: potteryTexture('#a8603a', '#3a2010', '#ead6a4'), roughness: .72, side: THREE.DoubleSide }), clay2: std({ map: potteryTexture('#2c7c84', '#c99a2e', '#0f2f3a'), roughness: .32, side: THREE.DoubleSide }),
    plank: std({ map: plankTexture(), roughness: .8, side: THREE.DoubleSide }), coffin: std({ map: coffinTexture(), roughness: .42, metalness: .35 }),
    goldSmooth: new THREE.MeshStandardMaterial({ color: 0xf0bd58, metalness: 1, roughness: .26 }), dark: std({ color: 0x14100c, roughness: .5 }),
    // the drums: honed, grainy stone, not plastic
    columnRound: (() => { const c = drumCanvas(), map = finish(c), mr = goldLeaf(c, .86), grain = normalFromHeight(stoneHeight(256, 256, 1.2), 256, 256, 16); map.repeat.set(2, 1); mr.repeat.set(2, 1); grain.repeat.set(3, 4);
      return new THREE.MeshStandardMaterial({ map, roughnessMap: mr, roughness: 1, normalMap: grain, normalScale: new THREE.Vector2(1.2, 1.2), color: 0xffffff, metalnessMap: null, metalness: 0 }); })(), sand: new THREE.MeshStandardMaterial({ map: sandTex, transparent: true, opacity: .75, color: 0xcbb590, depthWrite: false, roughness: 1, polygonOffset: true, polygonOffsetFactor: -2 }),
    gems: [0xb3361c, 0x2fb3a5, 0x23439c].map(c => new THREE.MeshStandardMaterial({ color: c, emissive: c, emissiveIntensity: .35, roughness: .15, metalness: .2, flatShading: true })) });
  mats.rubble = std({ map: carved, bumpMap: carved, bumpScale: 1.2, roughness: .95, color: 0xa48a66 });
  mats.rock = mats.rubble;
  { const grain = normalFromHeight(stoneHeight(128, 128, .2), 128, 128, 10); grain.repeat.set(6, 6);
    mats.sandMound = std({ color: 0xb48a58, roughness: 1, normalMap: grain, normalScale: new THREE.Vector2(1.4, 1.4) });
    mats.sandPatch = [0, 1, 2].map(i => new THREE.MeshStandardMaterial({ map: sandPatchTexture(i), transparent: true, roughness: 1, metalness: 0, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3 })); }
  mats.beam = softBeam(0x9ad8d8, .1, true);
  { const pool = (rgb, op) => new THREE.MeshBasicMaterial({ map: radialTexture([[0, `rgba(${rgb},1)`], [.45, `rgba(${rgb},.35)`], [1, `rgba(${rgb},0)`]]), transparent: true, opacity: op,
      blending: THREE.AdditiveBlending, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, fog: true });
    mats.firePool = pool('255,140,60', .55); mats.beamPool = pool('120,220,215', .28); }
  { // the turquoise frieze: gold rules, a row of lotus flowers and buds in cream and gold on turquoise
    const W = 1024, H = 64, c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d');
    g.fillStyle = '#16aaa6'; g.fillRect(0, 0, W, H); g.fillStyle = '#c9963a'; g.fillRect(0, 0, W, 5); g.fillRect(0, H - 5, W, 5);
    for (let x = 16, k = 0; x < W; x += 32, k++) { if (k % 2) { poly(g, [[x - 9, 52], [x, 14], [x + 9, 52]], '#e8dcc0'); poly(g, [[x - 4, 52], [x, 26], [x + 4, 52]], '#c9963a'); } else { g.fillStyle = '#e8dcc0'; g.beginPath(); g.ellipse(x, 40, 5, 10, 0, 0, 7); g.fill(); } }
    for (let i = 0; i < 900; i++) { g.fillStyle = `rgba(${Math.random() < .6 ? '20,12,6' : '255,240,210'},${rnd(.05, .2)})`; g.fillRect(rnd(0, W), rnd(0, H), rnd(1, 3), rnd(1, 2)); }   // worn paint
    const t = finish(c, 8); t.repeat.set(2, 1); mats.frieze = std({ map: t, roughness: .85 }); }
  { const shaft = pedestalStone(true), cap = pedestalStone(false); cap.map.wrapS = cap.map.wrapT = cap.nrm.wrapS = cap.nrm.wrapT = THREE.RepeatWrapping;
    mats.pedStone = std({ map: shaft.map, normalMap: shaft.nrm, normalScale: new THREE.Vector2(1.6, 1.6), roughness: .9, color: 0xd8c4a8 });
    pedestalBand(mats.pedStone);
    mats.pedCap = std({ map: cap.map, normalMap: cap.nrm, normalScale: new THREE.Vector2(1.6, 1.6), roughness: .9, color: 0xb8a488 }); }
  mats.pillarGold = new THREE.MeshStandardMaterial({ color: 0xe8b450, metalness: 1, roughness: .48 });   // satin gold: thin polished rings sparkle in motion
  mats.platform = std({ map: carved, bumpMap: carved, bumpScale: .5, roughness: .7, color: 0xa88c68 });
  { const gl = (o) => new THREE.MeshPhysicalMaterial({ roughness: .3, metalness: 0, clearcoat: 1, clearcoatRoughness: .1, ...o });   // glossy lacquer
    Object.assign(mats, { lapis: gl({ color: 0x2552b8 }), turq: gl({ color: 0x22b3a8 }), carnelian: gl({ color: 0xc03a1c }), eyeWhite: gl({ color: 0xf2ece0 }), lips: gl({ color: 0x7a2a18 }),
      lapisGold: gl({ map: stripeTexture('#2552b8', '#e2b23a', 6) }) });
    mats.coffin = new THREE.MeshPhysicalMaterial({ map: mats.coffin.map, roughness: .35, metalness: .3, clearcoat: 1, clearcoatRoughness: .12 });
    mats.nemes = gl({ map: mats.nemes.map, roughness: .35 }); }
  mats.ray = softBeam(0xffcf8a, .07);           // faint: a hint of light in the haze
  const corTex = corniceTexture(); corTex.repeat.set(1, 1.4);
  Object.assign(mats, { cornice: (() => { const mr = goldLeaf(corTex.image, .8); mr.repeat.copy(corTex.repeat); return std({ map: corTex, roughnessMap: mr, metalnessMap: mr, roughness: 1, metalness: 1, color: 0xc8b494 }); })(), chest: (() => { const c = chestTexture(), map = finish(c, 4), mr = goldLeaf(c, .34); return new THREE.MeshStandardMaterial({ map, roughnessMap: mr, metalnessMap: mr, roughness: 1, metalness: 1 }); })(), ebony: std({ color: 0x141210, roughness: .35 }),
    wingedSun: new THREE.MeshStandardMaterial({ map: wingedSunTexture(), transparent: true, alphaTest: .4, roughness: .38, metalness: .45, color: 0xe6d6c0, side: THREE.DoubleSide }) });
  eyeMat = new THREE.MeshBasicMaterial({ color: 0x40ffd8 });
  { const s = new THREE.Shape(); s.moveTo(-.12, .2); s.lineTo(.12, .2); s.quadraticCurveTo(.2, .16, .225, .0); s.lineTo(.205, -.19); s.lineTo(-.205, -.19); s.lineTo(-.225, .0); s.quadraticCurveTo(-.2, .16, -.12, .2);
    G.nemesDrape = new THREE.ExtrudeGeometry(s, { depth: .05, bevelEnabled: true, bevelSize: .012, bevelThickness: .012, bevelSegments: 2 }); }
  Object.assign(G, {
    dome: new THREE.SphereGeometry(1, 24, 12, 0, Math.PI * 2, 0, Math.PI * .56), ring: new THREE.TorusGeometry(1, .1, 8, 28),
    cobra: new THREE.ConeGeometry(.014, .07, 8), beard: new THREE.CylinderGeometry(.017, .026, .13, 10), collar: new THREE.CylinderGeometry(.065, .165, .06, 28, 1, true),
    holderRing: new THREE.TorusGeometry(.075, .014, 8, 20), holderCup: new THREE.CylinderGeometry(.075, .05, .1, 12, 1, true),
    firebowl: new THREE.LatheGeometry([[0, 0], [.08, 0], [.1, .04], [.07, .1], [.2, .2], [.33, .3], [.37, .37], [.34, .37], [.2, .27], [0, .23]].map(p => new THREE.Vector2(p[0], p[1])), 20), petal: new THREE.ConeGeometry(.05, .15, 4),
    floor: new THREE.PlaneGeometry(HALF_W * 2, ROOM), runner: new THREE.PlaneGeometry(2.4, ROOM), wall: new THREE.PlaneGeometry(ROOM, HEIGHT),
    stick: new THREE.CylinderGeometry(.06, .09, .9, 6), cup: new THREE.CylinderGeometry(.16, .08, .2, 8),
    heap: new THREE.SphereGeometry(1, 14, 6, 0, Math.PI * 2, 0, Math.PI / 2), coin: new THREE.LatheGeometry([[0, -.0125], [.077, -.0125], [.086, 0], [.077, .0125], [0, .0125]].map(p => new THREE.Vector2(p[0], p[1])), 12),   // rounded rim, 96 triangles rock: rockGeo(1),
    nemes: new THREE.CylinderGeometry(.36, .62, .82, 4), eye: new THREE.SphereGeometry(.045, 8, 6), ball: new THREE.SphereGeometry(1, 12, 10),
    sarc: new THREE.CylinderGeometry(.66, .44, 2.9, 6), column: brokenDrumGeo(),                                                // a broken drum of a column: weathered, its ends jagged disc: new THREE.CylinderGeometry(.5, .5, .1, 24),
    shaft: new THREE.CylinderGeometry(.35, 1.7, HEIGHT, 40, 8, true),
    urn: new THREE.LatheGeometry([[0, 0], [.14, 0], [.165, .03], [.13, .07], [.2, .2], [.3, .42], [.335, .6], [.3, .78], [.2, .9], [.13, .96], [.12, 1.04], [.17, 1.1], [.19, 1.125], [.16, 1.125], [.1, 1.06]].map(p => new THREE.Vector2(p[0], p[1])), 24),
    lug: new THREE.TorusGeometry(.075, .02, 6, 12, Math.PI), goblet: new THREE.LatheGeometry([[0, 0], [.07, 0], [.075, .015], [.02, .04], [.018, .14], [.05, .17], [.085, .28], [.09, .3], [.075, .3], [.04, .19], [0, .18]].map(p => new THREE.Vector2(p[0], p[1])), 14), gem: new THREE.OctahedronGeometry(.05),
    coffin: new THREE.LatheGeometry([[0, 0], [.3, 0], [.35, .05], [.31, .25], [.34, .9], [.43, 1.6], [.52, 2.05], [.48, 2.2], [.31, 2.3], [.275, 2.38], [.3, 2.5], [.31, 2.62], [.26, 2.75], [.14, 2.84], [0, 2.86]].map(p => new THREE.Vector2(p[0], p[1])), 28),
    rod: new THREE.CylinderGeometry(.014, .014, .55, 6), chestLid: new THREE.CylinderGeometry(.31, .31, .95, 14, 1, false, 0, Math.PI), sand: new THREE.PlaneGeometry(2.2, ROOM),
    rocks: [rockGeo(1), rockGeo(2.3), rockGeo(4.1)], wallBits: [wallBitGeo(.2, .52), wallBitGeo(.5, .5), wallBitGeo(.78, .55), wallBitGeo(.35, .45)], columnBase: new THREE.CylinderGeometry(.6, .66, .12, 18).translate(0, .06, 0),
    capital: new THREE.LatheGeometry([[.44, 0], [.47, .1], [.62, .42], [.72, .5], [.66, .5], [0, .5]].map(p => new THREE.Vector2(p[0], p[1])), 20),
    cornice: corniceGeo(HALF_W * 2), pool: new THREE.PlaneGeometry(1, 1), sandMound: (() => { const gm = new THREE.SphereGeometry(1, 20, 8, 0, Math.PI * 2, 0, Math.PI / 2); const p = gm.attributes.position, v = new THREE.Vector3(); for (let i = 0; i < p.count; i++) { v.fromBufferAttribute(p, i); const k = 1 + .18 * Math.sin(Math.atan2(v.x, v.z) * 3 + 1) + .1 * Math.sin(Math.atan2(v.x, v.z) * 7); p.setXYZ(i, v.x * k, v.y, v.z * k); } gm.computeVertexNormals(); return gm; })(), frieze: new THREE.PlaneGeometry(ROOM, .42), ballHi: new THREE.SphereGeometry(1, 32, 24), armCap: new THREE.CapsuleGeometry(.055, .32, 6, 16),
    brazierStand: new THREE.LatheGeometry([[0, 0], [.24, 0], [.25, .04], [.2, .07], [.11, .12], [.07, .2], [.065, .6], [.08, .66], [.07, .7], [.09, .8], [.17, .86], [0, .86]].map(p => new THREE.Vector2(p[0], p[1])), 18), wingedSun: new THREE.PlaneGeometry(3.4, .85),
    papBase: lathe([[0, 0], [.56, 0], [.6, .035], [.61, .09], [.57, .14], [.46, .16], [0, .16]], 40),
    papShaft: lobed(lathe([[0, 0], [.34, 0], [.36, .02], [.42, .06], [.46, .14], [.455, .4], [.44, .7], [.42, .92], [.41, 1], [0, 1]], 48)),
    papCap: lobed(lathe([[0, 0], [.41, 0], [.44, .06], [.54, .25], [.6, .45], [.57, .62], [.47, .78], [.38, .88], [.36, .9], [0, .9]], 48), 8, .09),
    papBand: new THREE.TorusGeometry(.47, .03, 6, 32),
    torchCup: lathe([[0, 0], [.05, 0], [.065, .04], [.045, .1], [.05, .18], [.1, .26], [.18, .32], [.23, .35], [.24, .37], [.2, .37], [0, .32]], 28),
    marbleShaft: lathe([[0, 0], [.42, 0], [.45, .02], [.46, .06], [.46, .5], [.45, .9], [.44, 1], [0, 1]], 48), torusRod: new THREE.CylinderGeometry(.075, .075, 1, 18, 1, true),
    bowl: new THREE.LatheGeometry([[0, 0], [.16, 0], [.2, .06], [.5, .3], [.46, .3], [.18, .1], [0, .1]].map(p => new THREE.Vector2(p[0], p[1])), 14),
  });

  { const envTex = tex.env = torchlitEnvironment();
    for (const [m, k] of [[mats.gold, .8], [mats.goldSmooth, .9], [mats.pillarGold, .55], [mats.coin, 1.2], [mats.coinPile, 1.1], [mats.heap, 1], [mats.heapCore, .5], [mats.brass, .9], [mats.bronze, .8],
      [mats.column, .3], [mats.jamb, .3], [mats.lintel, .3], [mats.columnRound, .06], [mats.papyrus, .3], [mats.coffin, .8], [mats.nemes, .6], [mats.lapis, .6], [mats.turq, .6], [mats.carnelian, .6], [mats.lapisGold, .6], [mats.eyeWhite, .4], [mats.marble, .4], [mats.chest, .6], [mats.capital, .35], [mats.binding, .35], [mats.pillar, .3], [mats.cornice, .35], [mats.ceil, .35], [mats.slab, .42], ...mats.walls.map(w => [w, .5])]) { m.envMap = envTex; m.envMapIntensity = k; m.needsUpdate = true; } }
  const [[lib, gltf], [backpack, { anubis, statueBody }, vases, torchGltf, bSnake, pillarGltf, ...emblemGltfs]] = await models;
  signal.throwIfAborted();

  if (bSnake) BRAZ.snake = fitModel(bSnake.scene, .55);
  if (pillarGltf) { const f = fitModel(pillarGltf.scene, HEIGHT - PLAT_H - .01); f.g.scale.set(.78, 1, .78); COLUMN.src = f.g;
    f.g.traverse(m => { if (m.isMesh) { m.material.envMap = tex.env; m.material.envMapIntensity = .1; tealBands(m.material); } }); }
  if (torchGltf) {     // wall plate at x = 0, reaching out along +x, TORCH.H tall, centred on y
    const o = torchGltf.scene, w = new THREE.Group(); w.add(o); let b = new THREE.Box3().setFromObject(w);
    const k = TORCH.H / b.getSize(new THREE.Vector3()).y; w.scale.setScalar(k); w.rotation.y = TORCH.TURN || 0; b.setFromObject(w);
    w.position.set(-b.min.x, -(b.min.y + b.max.y) / 2, -(b.min.z + b.max.z) / 2); b.setFromObject(w);
    TORCH.fire.set(b.max.x - .1, b.max.y - .2, 0);
    w.traverse(m => { if (m.isMesh) { m.castShadow = true; m.receiveShadow = true; } });
    TORCH.src = new THREE.Group(); TORCH.src.add(w);
  }
  if (vases) {
    // glazed and vivid: the paint richer and more saturated, a glossy clear coat over it that mirrors the torchlit room
    vases.scene.traverse(o => { if (!o.isMesh) return; o.castShadow = o.receiveShadow = true; POTS.list.push(o);
      const m = o.material; o.material = new THREE.MeshPhysicalMaterial({ map: vivid(m.map), normalMap: m.normalMap, normalScale: new THREE.Vector2(.7, .7), aoMap: m.aoMap,
        roughness: .38, metalness: 0, clearcoat: 1, clearcoatRoughness: .12, envMap: tex.env, envMapIntensity: .9, color: 0x8a7a70 }); });   // a deeper, richer body
    const tallest = Math.max(...POTS.list.map(m => new THREE.Box3().setFromObject(m).getSize(V).y));
    POTS.list = POTS.list.map(m => { m.parent.remove(m); m.position.set(0, 0, 0); return m; }); POTS.k = POTS.H / tallest;
  }
  if (statueBody) prepareStatue(statueBody, lib.animations.find(c => c.name === 'Sitting_Idle_Loop'));
  if (anubis) {
    anubis.scene.traverse(o => { if (o.isMesh) { o.castShadow = o.receiveShadow = true; const m = o.material; if (m && m.envMapIntensity !== undefined) m.envMapIntensity = .6; } });
    ANUBIS.src = anubis.scene; mats.plinthText = std({ map: plinthTexture(), bumpMap: tex.wallBump, bumpScale: .4, roughness: .85, color: 0xc4b08c });
  }
  for (let i = 0; i < SEGMENTS; i++) {
    if (frame.dataset.fallback) { renderer.dispose(); return; }
    await new Promise(resolve => setTimeout(resolve, 0));
    segs.push(buildSegment());
  }
  signal.throwIfAborted();
  emblemGltfs.forEach((asset, i) => installEmblem(i, asset));
  for (const f of flames) f.wall = true;

  farGlow = sprite(tex.far, { fog: false, opacity: .9 }); farGlow.scale.set(30, 22, 1); farGlow.renderOrder = -1; scene.add(farGlow);
  motes = makePoints(420, .07, tex.dot, 0xffc890, .6);
  for (let i = 0; i < motes.n; i++) { motes.pos.setXYZ(i, rnd(-HALF_W, HALF_W), rnd(.2, HEIGHT - .3), rnd(-23, 9) - STAND); motes.v[i * 3] = rnd(-.06, .06); motes.v[i * 3 + 1] = rnd(-.03, .07); motes.v[i * 3 + 2] = rnd(-.05, .05); }
  embers = makePoints(46, .09, tex.dot, 0xff8a30, 1); for (let i = 0; i < embers.n; i++) { embers.pos.setY(i, -99); embers.life[i] = rnd(0, 2); }
  grit = makePoints(160, .1, tex.dot, 0xb39a78, .8, THREE.NormalBlending); for (let i = 0; i < grit.n; i++) grit.pos.setY(i, -99);

  // The explorer: a realistic-proportioned body, outfit, head, hat and pack assembled by
  // tools/build_explorer.py; his movements come from the animation library, which shares the skeleton.
  // (Allyce, setupAllyce below, stood in for him for a while; he is back as the hero)
  if (backpack) packModel = { name: packChoice, scene: backpack.scene };
  hero = gltf.scene; hero.scale.setScalar(HERO_SCALE);
  hero.traverse(o => {
    if (!o.isMesh) return;
    o.frustumCulled = false; o.castShadow = true;
    const m = o.material;
    if (/Hair/i.test(m.name)) { m.color.setHex(0x4a2e18); m.transparent = false; m.alphaTest = .35; m.side = THREE.DoubleSide; m.depthWrite = true; }   // the pack's hair is grey, made to be tinted
    if (m.name === 'MI_Peasant') m.color.setHex(0xd8b88c);       // the cream shirt goes khaki, the trousers a warmer brown
    if (m.normalScale) m.normalScale.multiplyScalar(.8);
    if (DETAIL_OF[m.name]) surfaceDetail(m, DETAIL_OF[m.name]);
    const tint = { Canvas: 0x6b5a34, CanvasDark: 0x4f4226, Bedroll: 0x7a3526, Leather: 0x4a2a13, Brass: 0xb58d3c, Rope: 0xa58c58, Canteen: 0x3f4d3c, Felt: 0x3a2614, Band: 0x120904 }[m.name]; if (tint) m.color.setHex(tint);
  });
  heroRoot = new THREE.Group(); heroRoot.add(hero); scene.add(heroRoot);
  const blob = new THREE.Mesh(new THREE.CircleGeometry(.55, 20), new THREE.MeshBasicMaterial({ color: 0, transparent: true, opacity: .16, depthWrite: false }));
  blob.rotation.x = -Math.PI / 2; blob.position.y = .02; heroRoot.add(blob);
  mixer = new THREE.AnimationMixer(hero);
  // The game's five moves come from the library, but his torch arm (the left: that is the hand the library's torch pose raises) is layered separately:
  //  - "grip": the fingers of that hand always stay closed round the torch;
  //  - "carry": while he stands or runs, that arm keeps the torch-carrying pose, so the torch is
  //    held up and steady instead of being pumped like a sprinter's fist.
  const ARM = /^(clavicle_r|upperarm_r|lowerarm_r|hand_r)\./, FINGERS = /^(index|middle|ring|pinky|thumb)_\d\d(_leaf)?_r\./;
  const pick = (clip, name, keep) => new THREE.AnimationClip(name, clip.duration, clip.tracks.filter(keep));
  const src = n => lib.animations.find(c => c.name === n);
  const torchIdle = src('Idle_Torch_Loop');
  const MOVES = { Idle: ['Idle_Torch_Loop', true], Running_A: ['Sprint_Loop', true], Hit_B: ['Hit_Head', false], Death_A: ['Death01', false], Cheer: ['Dance_Loop', false] };
  for (const [name, [clipName, carries]] of Object.entries(MOVES)) {
    const clip = src(clipName); if (!clip) { console.warn('animation missing:', clipName); continue; }
    actions[name] = mixer.clipAction(pick(clip, name, t => !FINGERS.test(t.name) && !(carries && ARM.test(t.name))));
  }
  mixer.clipAction(pick(torchIdle, 'grip', t => FINGERS.test(t.name))).play();
  carry = mixer.clipAction(pick(torchIdle, 'carry', t => ARM.test(t.name))); carry.play();

  // he carries a torch: it lights the room around him as he goes. Put it in his fist: the handle lies
  // along the row of knuckles, through the middle of the curled fingers, flame on the thumb side.
  const torch = makeHandTorch(), hand = hero.getObjectByName('hand_l');
  if (hand) {
    actions.Idle.play(); mixer.update(0); hero.updateMatrixWorld(true);
    const local = n => { const b = hero.getObjectByName(n); return b ? hand.worldToLocal(b.getWorldPosition(new THREE.Vector3())) : null; };
    const joints = ['index', 'middle', 'ring', 'pinky'].flatMap(f => ['_01_l', '_02_l', '_03_l'].map(s => local(f + s))).filter(Boolean);
    const a = local('index_01_l'), b = local('pinky_01_l');
    if (joints.length && a && b) {
      const centre = joints.reduce((s, p) => s.add(p), new THREE.Vector3()).multiplyScalar(1 / joints.length);
      torch.position.copy(centre); torch.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), a.sub(b).normalize());
    }
    actions.Idle.stop();
    hand.add(torch);
  } else { torch.position.set(.3, 1.1, 0); hero.add(torch); }
  API._torch = torch; torchObj = torch; torchHome = { parent: torch.parent, p: torch.position.clone(), q: torch.quaternion.clone(), s: torch.scale.clone(), base: torch.userData.rec.base };
  dressHero();
  const nextDoors = await upcoming;
  signal.throwIfAborted();
  report({ stage: 'Preparing scene', value: .94 });
  nextDoors.forEach((asset, i) => installEmblem(i + 2, asset));
  document.removeEventListener('scene3d-retry', retry);
  await finishHero();
  if (!API.ready) return;
  // Treasure and coffin kits first appear in rooms 2 and 4. Two background workers.
  const queue = ['chest/chest', 'sarcophagus/sarcophagus'];
  async function decorate() {
    while (queue.length) {
      const path = queue.shift();
      const asset = await model(path, { background: true });
      if (!asset) return false;
      await spareFrame();
      if (path === 'chest/chest') prepareChest(asset);
      else prepareCoffin(asset);
      const textures = new Set();
      asset.scene.traverse(o => {
        for (const m of [o.material].flat()) for (const v of Object.values(m || {})) if (v?.isTexture) textures.add(v);
      });
      for (const t of textures) { await spareFrame(); if (!lost) renderer.initTexture(t); }
      for (const s of segs) {
        await spareFrame();
        for (const kit of s.userData.kits) upgradeKit(kit);
      }
    }
  }
  document.dispatchEvent(new Event('scene3d-background'));
  const decorations = await Promise.allSettled([decorate(), decorate()]);
  if (!signal.aborted) document.dispatchEvent(new CustomEvent('scene3d-complete', {
    detail: { degraded: decorations.some(job => job.status === 'rejected' || job.value === false) }
  }));
}
// his kit, restyled as a pulp adventurer: the big hiking pack and bedroll give way to a leather satchel on a strap
// across his body, and a coiled bullwhip hangs at his right hip. Everything is placed in his idle pose and then
// handed to a bone (pelvis or chest), so it moves with him.
function dressHero() {
  const HIDE = /^Explorer_(Pack|PackBrass|PackFlap|PackLeather|Bedroll|Canteen|Rope|Pouch|PouchFlap|PouchStud)$/;   // the old box pack: a new one is built below, fitted to his back
  hero.traverse(o => { if (o.isMesh && HIDE.test(o.name)) o.visible = false; });
  // the hat sat high and wide: shrink it round the base of its crown and seat it lower on his head (bind-pose units, metres)
  hero.traverse(o => { if (!o.isMesh || !/^Explorer_Hat/.test(o.name)) return; const a = o.geometry.attributes.position;
    for (let i = 0; i < a.count; i++) a.setXYZ(i, a.getX(i) * .84, 1.725 + (a.getY(i) - 1.76) * .84, -.03 + (a.getZ(i) + .03) * .84);
    a.needsUpdate = true; o.geometry.computeBoundingSphere(); });
  // cowboy boots instead of floppy cavalier ones: the flared, turned-down tops are drawn in to a straight shaft
  // round the leg, and the toes narrow to a point
  hero.traverse(o => { if (!o.isSkinnedMesh || !/Male_Peasant_Feet/.test(o.name + ' ' + o.parent.name)) return;
    const a = o.geometry.attributes.position, mid = {};
    for (let i = 0; i < a.count; i++) { const sd = a.getX(i) > 0 ? 1 : -1, b = sd * 100 + Math.round(a.getY(i) / .03); (mid[b] = mid[b] || [0, 0, 0])[0] += a.getX(i); mid[b][1] += a.getZ(i); mid[b][2]++; }
    const shin = { 1: mid[100 + 6], '-1': mid[-100 + 6] };                   // the leg's centre just above the ankle
    for (let i = 0; i < a.count; i++) { let x = a.getX(i), z = a.getZ(i); const y = a.getY(i), sd = x > 0 ? 1 : -1, c = shin[sd];
      const cx = c[0] / c[2], cz = c[1] / c[2];
      const k = THREE.MathUtils.lerp(1, .68, THREE.MathUtils.smoothstep(y, .24, .4)) * THREE.MathUtils.lerp(1, .86, THREE.MathUtils.smoothstep(y, .34, .4));   // the shaft, its folded top band drawn in flush
      x = cx + (x - cx) * k; z = cz + (z - cz) * k;
      if (y < .12) x = cx + (x - cx) * THREE.MathUtils.lerp(1, .5, THREE.MathUtils.smoothstep(z, cz + .04, cz + .17));   // the pointed toe
      a.setXYZ(i, x, y, z); }
    a.needsUpdate = true; o.geometry.computeVertexNormals(); });
  // and the baggy trouser bottoms that ballooned over them are slimmed, tucked into the boot tops
  hero.traverse(o => { if (!o.isSkinnedMesh || !/Male_Peasant_Legs/.test(o.name + ' ' + o.parent.name)) return;
    const a = o.geometry.attributes.position, mid = {};
    for (let i = 0; i < a.count; i++) { const b = (a.getX(i) > 0 ? 100 : -100) + Math.round(a.getY(i) / .04); (mid[b] = mid[b] || [0, 0, 0])[0] += a.getX(i); mid[b][1] += a.getZ(i); mid[b][2]++; }
    for (let i = 0; i < a.count; i++) { const y = a.getY(i); if (y > .7) continue; const c = mid[(a.getX(i) > 0 ? 100 : -100) + Math.round(y / .04)];
      const cx = c[0] / c[2], cz = c[1] / c[2], k = THREE.MathUtils.lerp(.72, 1, THREE.MathUtils.smoothstep(y, .45, .7));
      a.setX(i, cx + (a.getX(i) - cx) * k); a.setZ(i, cz + (a.getZ(i) - cz) * k); }
    a.needsUpdate = true; o.geometry.computeVertexNormals(); });
  // a leather jacket: the shirt (body and sleeves) copied, puffed out a little along its normals and dressed in brown
  // leather, open down the front so the khaki shirt shows. It shares his skeleton, so it moves with him.
  const hide = (() => { const c = document.createElement('canvas'); c.width = c.height = 256; const g = c.getContext('2d');   // worn brown leather: mottled, scuffed lighter, creased
    g.fillStyle = '#4a2a16'; g.fillRect(0, 0, 256, 256);
    for (let i = 0; i < 900; i++) { const l = Math.random(); g.fillStyle = `rgba(${l > .5 ? '120,74,40' : '30,16,8'},${.05 + Math.random() * .1})`; g.beginPath(); g.arc(Math.random() * 256, Math.random() * 256, 2 + Math.random() * 14, 0, 7); g.fill(); }
    g.strokeStyle = 'rgba(20,10,4,.35)'; g.lineWidth = 1;
    for (let i = 0; i < 60; i++) { const x = Math.random() * 256, y = Math.random() * 256; g.beginPath(); g.moveTo(x, y); g.quadraticCurveTo(x + rnd(-20, 20), y + rnd(-6, 6), x + rnd(-30, 30), y + rnd(-10, 10)); g.stroke(); }
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; return t; })();
  const jacketM = new THREE.MeshStandardMaterial({ map: hide, color: 0xffffff, roughness: .66, metalness: 0 }), jackets = [];
  hero.traverse(o => { if (o.isSkinnedMesh && /Male_Peasant_(Body|Arms)/.test(o.name + ' ' + o.parent.name)) jackets.push(o); });
  // his arm bones in the bind pose (arms straight out along x), measured from the model: shoulder, elbow, wrist
  const ARM_X = [.192, .443, .683], ARM_Y = 1.456, ARM_Z = -.068;
  // a point's place along the arm (0 shoulder, 1 elbow, 2 wrist) and the sleeve's radius there
  const along = ax => ax < ARM_X[1] ? (ax - ARM_X[0]) / (ARM_X[1] - ARM_X[0]) : 1 + (ax - ARM_X[1]) / (ARM_X[2] - ARM_X[1]);
  const sleeveR = t => t < 1 ? THREE.MathUtils.lerp(.076, .062, Math.max(0, t)) : THREE.MathUtils.lerp(.062, .048, Math.min(1, t - 1));
  const onTube = (v, r) => { const ax = Math.abs(v.x), k = THREE.MathUtils.smoothstep(ax, .15, .23); if (!k) return;
    const d = new THREE.Vector2(v.y - ARM_Y, v.z - ARM_Z); if (d.lengthSq() < 1e-8) return; d.setLength(r(along(ax)));
    v.y = THREE.MathUtils.lerp(v.y, ARM_Y + d.x, k); v.z = THREE.MathUtils.lerp(v.z, ARM_Z + d.y, k); };
  for (const o of jackets) {
    const cloth = o.material.name === 'MI_Peasant', src = o.geometry, v = new THREE.Vector3(), nv = new THREE.Vector3();
    if (cloth) {   // the shirt's own puffed sleeves are drawn in to just inside the jacket's, so they never show through
      const a = src.attributes.position; for (let i = 0; i < a.count; i++) { v.fromBufferAttribute(a, i); onTube(v, t => sleeveR(t) - .014); a.setXYZ(i, v.x, v.y, v.z); }
      a.needsUpdate = true; src.computeVertexNormals(); }
    const g = src.clone(), pos = g.attributes.position, nor = g.attributes.normal, idx = [];
    for (let i = 0; i < pos.count; i++) { v.fromBufferAttribute(pos, i).addScaledVector(nv.fromBufferAttribute(nor, i), .016); onTube(v, sleeveR); pos.setXYZ(i, v.x, v.y, v.z); }
    const n = g.index ? g.index.count : pos.count;
    for (let k = 0; k < n; k += 3) { const t = [0, 1, 2].map(j => g.index ? g.index.getX(k + j) : k + j);
      const cx = t.reduce((s, q) => s + pos.getX(q), 0) / 3, cz = t.reduce((s, q) => s + pos.getZ(q), 0) / 3, cy = t.reduce((s, q) => s + pos.getY(q), 0) / 3;
      if (!cloth && Math.abs(cx) > ARM_X[2] - .012) continue;                                     // sleeves run to the wrist; the hands stay bare
      if (cz > .02 && Math.abs(cx) < .075 && cy < 1.5) continue;                                 // the open front
      if (cy < 1.09 && Math.abs(cx) < .3) continue;                                              // it ends at the waist: the khaki shirt shows below
      idx.push(...t); }
    g.setIndex(idx); g.computeVertexNormals();
    const jk = new THREE.SkinnedMesh(g, jacketM); jk.name = o.name + '_Jacket'; jk.castShadow = true; jk.frustumCulled = false;
    jk.bind(o.skeleton, o.bindMatrix); o.parent.add(jk);
  }
  actions.Idle.play(); mixer.update(0); heroRoot.updateMatrixWorld(true);
  const W = n => hero.getObjectByName(n).getWorldPosition(new THREE.Vector3());
  const tr = W('thigh_r'), tl = W('thigh_l'), cr = W('clavicle_r'), chest = W('spine_03');
  const up = new THREE.Vector3(0, 1, 0), side = tr.clone().sub(tl).setY(0).normalize(), fwd = new THREE.Vector3().crossVectors(up, side);
  const basis = (o, x, y, z) => o.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
  const leather = new THREE.MeshStandardMaterial({ color: 0x4a2a16, roughness: .55, metalness: 0 });
  const brass = new THREE.MeshStandardMaterial({ color: 0xc89a48, roughness: .35, metalness: .9 });
  // the whip: braided leather, so stripes run diagonally round the coil
  const braid = (() => { const c = document.createElement('canvas'); c.width = 64; c.height = 16; const g = c.getContext('2d');
    g.fillStyle = '#5a3419'; g.fillRect(0, 0, 64, 16); g.strokeStyle = '#2a160a'; g.lineWidth = 2.2;
    for (let x = -16; x < 80; x += 8) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x + 16, 16); g.stroke(); }
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(36, 1); return t; })();
  const whipM = new THREE.MeshStandardMaterial({ map: braid, color: 0xffffff, roughness: .5, metalness: 0 });
  const whip = new THREE.Group();
  [[.125, 0, 0, 0], [.118, .018, .01, .12], [.122, .034, -.008, -.08], [.112, .05, .006, .2]].forEach(([r, dz, dy, tilt]) => {
    const ring = new THREE.Mesh(new THREE.TorusGeometry(r, .014, 8, 40), whipM); ring.position.set(dy * .5, dy, dz); ring.rotation.set(tilt * .4, tilt, 0); whip.add(ring); });
  const grip = new THREE.Mesh(new THREE.CylinderGeometry(.02, .024, .3, 10), leather); grip.position.set(.07, .15, .03); grip.rotation.z = -.5; whip.add(grip);
  const knob = new THREE.Mesh(new THREE.SphereGeometry(.026, 10, 8), brass); knob.position.set(.145, .28, .03); whip.add(knob);
  basis(whip, fwd, up, side); whip.position.copy(tr).addScaledVector(side, .15).addScaledVector(up, -.06).addScaledVector(fwd, -.02);
  // the satchel on his left hip, its flap and buckle facing out
  const out = side.clone().negate(), satchel = new THREE.Group();
  const bagGeo = new THREE.BoxGeometry(.28, .22, .08, 6, 6, 2), bp = bagGeo.attributes.position;   // stuffed: the faces bulge and the edges round off
  for (let i = 0; i < bp.count; i++) { const x = bp.getX(i) / .14, y = bp.getY(i) / .11, z = bp.getZ(i); bp.setZ(i, z * (1 + .5 * (1 - x * x) * (1 - y * y)) * (1 - .25 * x * x * y * y)); bp.setX(i, bp.getX(i) * (1 - .06 * y * y)); }
  bagGeo.computeVertexNormals(); const bag = new THREE.Mesh(bagGeo, leather); satchel.add(bag);
  const flap = new THREE.Mesh(new THREE.BoxGeometry(.27, .14, .012), new THREE.MeshStandardMaterial({ color: 0x3a2010, roughness: .6 })); flap.position.set(0, .045, .063); satchel.add(flap);
  const buckle = new THREE.Mesh(new THREE.BoxGeometry(.05, .04, .01), brass); buckle.position.set(0, -.02, .071); satchel.add(buckle);
  basis(satchel, fwd.clone().negate(), up, out); satchel.position.copy(tl).addScaledVector(out, .16).addScaledVector(up, -.1).addScaledVector(fwd, -.02);
  // its strap: from the right shoulder, diagonally down across his back and his chest to the bag, laid on the
  // surface of his jacket (found by casting rays at him in this pose) so it never sinks into him
  const top = satchel.position.clone().addScaledVector(up, .12), sh = cr.clone().addScaledVector(up, .12).addScaledVector(side, .03);
  const body = []; hero.traverse(o => { if (o.isSkinnedMesh && o.visible && /Male_Peasant_(Body|Legs)|_Jacket$/.test(o.name)) body.push(o); });   // jacket, and the shirt and trousers below its hem
  const ahead0 = () => Math.sign(W('ball_l').sub(W('foot_l')).dot(fwd)) || 1;
  const R = new THREE.Raycaster(), strap = new THREE.Group();
  for (const k of [ahead0()]) { const d = fwd.clone().multiplyScalar(k), pts = [];   // only down his front: across his back it looked like a worm
    for (let i = 0; i <= 10; i++) { const t = i / 10, p = sh.clone().lerp(top, t); p.y = THREE.MathUtils.lerp(sh.y, top.y, t);
      R.set(p.clone().addScaledVector(d, 1), d.clone().negate()); const h = R.intersectObjects(body, false)[0];
      pts.push(h ? h.point.addScaledVector(d, .018) : p.clone()); }        // past his side (by the bag) it runs straight to the bag
    pts.unshift(sh.clone().addScaledVector(up, .02)); pts.push(top.clone().addScaledVector(d, .02));
    strap.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 40, .016, 6), leather)); }
  // the jacket's collar, turned up round the back of his neck
  const neck = W('neck_01'), collar = new THREE.Mesh(new THREE.CylinderGeometry(.115, .13, .09, 20, 1, true, Math.PI * .2, Math.PI * 1.6), new THREE.MeshStandardMaterial({ map: hide, roughness: .66, side: THREE.DoubleSide }));
  basis(collar, side, up, fwd); collar.rotateY(Math.PI); collar.position.copy(neck).addScaledVector(up, -.03).addScaledVector(fwd, -.015); collar.rotateX(-.12);
  scene.add(collar); hero.getObjectByName('spine_03').attach(collar);
  // his rucksack, built to fit: its inner face is shaped from where rays find the jacket across his back, so it hugs
  // the curve of his shoulder blades and waist; the outside is a padded canvas pillow with a flap, two buckled
  // straps and brass buckles. The shoulder straps are laid on the jacket the same way, over his shoulders and down
  // his chest, and back under his arms to the bottom of the pack.
  {
    const ahead = W('ball_l').sub(W('foot_l')).setY(0).normalize(), back = ahead.clone().negate();   // the way he faces, from his toes
    const lat = new THREE.Vector3().crossVectors(up, back).normalize();
    const torso = hero.getObjectByName('Male_Peasant_Body_Jacket'), R = new THREE.Raycaster(), shirt = hero.getObjectByName('Male_Peasant_Body');
    const shoulderY = W('upperarm_l').y, TOP = shoulderY - .1, BOT = TOP - .5, HALF = .2, DEPTH = .17;
    const onBack = (x, y) => { const base = chest.clone().addScaledVector(lat, x).setY(y);
      R.set(base.clone().addScaledVector(back, 1), ahead); const h = torso && R.intersectObject(torso, false)[0];
      return h ? h.point : base.addScaledVector(back, .16); };
    const pack = new THREE.Group();
    // The original custom shape costs over 1,000 skinned raycasts. Only build it as a fallback.
    if (!packModel) {
      const canvasTex = (() => { const c = document.createElement('canvas'); c.width = c.height = 128; const g = c.getContext('2d');
        g.fillStyle = '#7a6840'; g.fillRect(0, 0, 128, 128);
        for (let i = 0; i < 128; i += 2) { g.fillStyle = `rgba(40,30,14,${.06 + Math.random() * .06})`; g.fillRect(0, i, 128, 1); g.fillRect(i, 0, 1, 128); }
        for (let i = 0; i < 40; i++) { g.fillStyle = `rgba(30,20,8,${Math.random() * .12})`; g.beginPath(); g.arc(Math.random() * 128, Math.random() * 128, 4 + Math.random() * 14, 0, 7); g.fill(); }
        const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(3, 3); return t; })();
      const canvasM = new THREE.MeshStandardMaterial({ map: canvasTex, roughness: .9, metalness: 0 });
      const flapM = new THREE.MeshStandardMaterial({ map: canvasTex, color: 0xcfc0a0, roughness: .9, metalness: 0, side: THREE.DoubleSide });
      // a shell over a grid of points on his back: thickness(u, v) puffs out from the edges (u across, v up, both -1..1)
      const shell = (nu, nv, rect, thick, mat, closed) => {
        const pos = [], uv = [], idx = [], row = nu + 1;
        for (const layer of closed ? [0, 1] : [1]) for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) {
          const u = -1 + 2 * i / nu, v = -1 + 2 * j / nv, x = THREE.MathUtils.lerp(rect[0], rect[1], (u + 1) / 2), y = THREE.MathUtils.lerp(rect[2], rect[3], (v + 1) / 2);
          const p = onBack(x, y).addScaledVector(back, .008 + (layer ? thick(u, v) : 0)); pos.push(p.x, p.y, p.z); uv.push((u + 1) / 2, (v + 1) / 2); }
        const off = closed ? (nu + 1) * (nv + 1) : 0;
        for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) { const a = j * row + i, b = a + 1, c = a + row, d = c + 1;
          idx.push(off + a, off + b, off + d, off + a, off + d, off + c); if (closed) idx.push(a, d, b, a, c, d); }
        const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
        g.setIndex(idx); g.computeVertexNormals(); return new THREE.Mesh(g, mat); };
      const pillow = (u, v) => DEPTH * Math.pow(Math.max(0, 1 - Math.pow(Math.abs(u), 4)), .45) * Math.pow(Math.max(0, 1 - Math.pow(Math.abs(v), 4)), .45) * (.85 + .15 * (1 - v) / 2);
      pack.add(shell(18, 20, [-HALF, HALF, BOT, TOP], pillow, canvasM, true));
      // the flap over the top half, a little proud of the pack and hanging over its top edge
      const fv = v => (v + 1) / 2, flapY0 = THREE.MathUtils.lerp(BOT, TOP, .42);
      pack.add(shell(18, 10, [-HALF * .97, HALF * .97, flapY0, TOP + .01], (u, v) => pillow(u, THREE.MathUtils.lerp(-.16, .93, fv(v))) + .012 + .02 * Math.pow(fv(v), 6), flapM, false));
      // two leather straps down the flap with brass buckles, and a carry loop on top
      for (const k of [-.45, .45]) { const pts = [];
        for (let t = 0; t <= 8; t++) { const v = THREE.MathUtils.lerp(.98, -.35, t / 8), u = k; const y = THREE.MathUtils.lerp(BOT, TOP, (v + 1) / 2), x = u * HALF;
          pts.push(onBack(x, y).addScaledVector(back, .008 + pillow(u, v) + (v > -.16 ? .022 : .006))); }
        pack.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 24, .014, 6), leather));
        const b = new THREE.Mesh(new THREE.BoxGeometry(.045, .035, .012), brass); b.position.copy(pts[6]).addScaledVector(back, .01); basis(b, lat, up, back); pack.add(b); }
      pack.traverse(m => { if (m.isMesh) { m.castShadow = true; m.receiveShadow = true; } });
    }
    // shoulder straps: each point found on the jacket by a ray from outside toward the middle of his chest
    const core = chest.clone(), straps = new THREE.Group();
    const onJacket = (hint, lift = .02) => { const n = hint.clone().sub(core).normalize(); R.set(hint.clone().addScaledVector(n, .8), n.clone().negate());
      const h = R.intersectObjects([torso, shirt].filter(Boolean), false)[0]; return h ? h.point.addScaledVector(n, lift) : hint; };
    const at = (x, y, dir, out) => chest.clone().addScaledVector(lat, x).setY(y).addScaledVector(dir, out);
    if (!packModel) for (const sd of [-1, 1]) {
      const pts = [onBack(sd * .1, TOP - .02).addScaledVector(back, .022),
        onJacket(at(sd * .1, shoulderY - .02, back, .15)), onJacket(at(sd * .12, shoulderY + .06, up, 0).addScaledVector(up, .05)),
        onJacket(at(sd * .12, shoulderY - .06, ahead, .15)), onJacket(at(sd * .14, chest.y - .14, ahead, .15)),
        onJacket(at(sd * .18, chest.y - .22, lat.clone().multiplyScalar(sd).add(ahead).normalize(), .1)), onBack(sd * .18, BOT + .14).addScaledVector(back, .05)];
      straps.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts, false, 'centripetal'), 60, .02, 6), leather)); }
    straps.traverse(m => { if (m.isMesh) m.castShadow = true; });
    if (packModel) {   // a downloaded rucksack instead: stood upright, its back panel against his back, the size of the built one

      const cfg = { traveler: { ry: Math.PI, w: .46, trim: .3 } }[packModel.name];
      const m = packModel.scene; m.rotation.y = cfg.ry; const wrap = new THREE.Group(); wrap.add(m); wrap.updateMatrixWorld(true);
      let b = new THREE.Box3().setFromObject(wrap), sz = b.getSize(new THREE.Vector3()); m.scale.multiplyScalar(cfg.w / sz.x); wrap.updateMatrixWorld(true);
      b = new THREE.Box3().setFromObject(wrap); const c = b.getCenter(new THREE.Vector3()); m.position.sub(c); m.position.z -= b.min.z - c.z;   // body side (−z) at z = 0
      if (cfg.trim) { wrap.updateMatrixWorld(true); b = new THREE.Box3().setFromObject(wrap); const cut = b.min.z + cfg.trim * (b.max.z - b.min.z);   // drop its own shoulder straps, behind the back panel
        m.traverse(o => { if (!o.isMesh) return; const g = o.geometry, pa = g.attributes.position, ix = g.index, keep = [], v = new THREE.Vector3(), mw = o.matrixWorld;
          for (let k = 0; k < (ix ? ix.count : pa.count); k += 3) { let z = 0; for (let j = 0; j < 3; j++) z += v.fromBufferAttribute(pa, ix ? ix.getX(k + j) : k + j).applyMatrix4(mw).z / 3;
            if (z > cut) for (let j = 0; j < 3; j++) keep.push(ix ? ix.getX(k + j) : k + j); }
          g.setIndex(keep); g.computeBoundingBox(); g.computeBoundingSphere(); });
        wrap.updateMatrixWorld(true); m.position.z -= new THREE.Box3().setFromObject(wrap).min.z - .02; }   // and pull what is left in flush against his back
      m.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; if (o.material) { o.material.envMap = tex.env; o.material.envMapIntensity = .3; } } });
      // tilted to the slope of his back (found at the top and bottom of where it hangs), and seated against the jacket
      const pTop = onBack(0, TOP - .04), pBot = onBack(0, BOT + .08), slope = pTop.clone().sub(pBot).normalize(), out = new THREE.Vector3().crossVectors(lat, slope);
      basis(wrap, lat, slope, out); wrap.position.copy(pTop).lerp(pBot, .5).addScaledVector(out, -.015);
      wrap.updateMatrixWorld(true); wrap.position.addScaledVector(slope, (TOP + .07 - new THREE.Box3().setFromObject(wrap).max.y) / Math.max(.5, slope.y));   // its top where the shoulder straps come down
      pack.add(wrap);
    }
    straps.visible = false;   // the round tube straps looked like worms on his back
    if (packModel && packModel.name === 'traveler') {
      // flat stitched leather shoulder straps for the leather pack (its own hang loose in the model, so they are cut
      // off above): from under its bedroll up his back, over each shoulder, down his chest and back under his arm
      const stitch = (() => { const c = document.createElement('canvas'); c.width = 32; c.height = 64; const g = c.getContext('2d');
        g.fillStyle = '#5b3a20'; g.fillRect(0, 0, 32, 64); g.fillStyle = 'rgba(0,0,0,.25)'; g.fillRect(0, 0, 3, 64); g.fillRect(29, 0, 3, 64);
        g.fillStyle = '#7fa89a'; for (let y = 2; y < 64; y += 8) { g.fillRect(5, y, 2, 5); g.fillRect(25, y, 2, 5); }   // the pack's own blue-grey stitching
        const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.wrapT = THREE.RepeatWrapping; return t; })();
      const bandM = new THREE.MeshStandardMaterial({ map: stitch, roughness: .72, metalness: 0 });
      const band = (pts, w, t) => {     // a flat strap along pts, lying on the surface (its face turned away from his chest)
        const curve = new THREE.CatmullRomCurve3(pts, false, 'centripetal'), N = 64, L = curve.getLength(), pos = [], uv = [], idx = [];
        for (let i = 0; i <= N; i++) { const p = curve.getPointAt(i / N), tg = curve.getTangentAt(i / N), n = p.clone().sub(core).normalize();
          n.sub(tg.clone().multiplyScalar(n.dot(tg))).normalize(); const b = new THREE.Vector3().crossVectors(n, tg).normalize();
          for (const [sx, sy] of [[-1, 1], [1, 1], [1, -1], [-1, -1]]) { const q = p.clone().addScaledVector(b, sx * w / 2).addScaledVector(n, sy * t / 2); pos.push(q.x, q.y, q.z); uv.push(sx < 0 ? 0 : 1, L * i / N * 6); } }
        for (let i = 0; i < N; i++) for (let k = 0; k < 4; k++) { const a = i * 4 + k, b2 = i * 4 + (k + 1) % 4, c = a + 4, d = b2 + 4; idx.push(a, c, b2, b2, c, d); }
        const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx); g.computeVertexNormals();
        const m = new THREE.Mesh(g, bandM); m.castShadow = true; return m; };
      const packTop = TOP - .01;
      for (const sd of [-1, 1]) {
        const pts = [onBack(sd * .1, packTop).addScaledVector(back, .03),
          onJacket(at(sd * .1, (packTop + shoulderY) / 2, back, .15), .012), onJacket(at(sd * .11, shoulderY, back, .15), .012),
          onJacket(at(sd * .12, shoulderY + .06, up, 0).addScaledVector(up, .05), .012),
          onJacket(at(sd * .12, shoulderY - .05, ahead, .15), .012), onJacket(at(sd * .14, chest.y - .12, ahead, .15), .012),
          onJacket(at(sd * .18, chest.y - .24, lat.clone().multiplyScalar(sd).add(ahead).normalize(), .1), .012),
          onBack(sd * .21, (TOP + BOT) / 2 - .04).addScaledVector(back, .05)];   // into the side of the pack, under his arm
        pack.add(band(pts, .055, .012)); }
    }
    scene.add(pack, straps); hero.getObjectByName('spine_03').attach(pack); hero.getObjectByName('spine_03').attach(straps);
  }
  for (const o of [whip, satchel, strap]) o.traverse(m => { if (m.isMesh) m.castShadow = true; });
  scene.add(whip, satchel, strap);
  hero.getObjectByName('pelvis').attach(whip); hero.getObjectByName('pelvis').attach(satchel); hero.getObjectByName('spine_03').attach(strap);
  satchel.visible = strap.visible = false;   // the user dropped the satchel once he had a rucksack
  actions.Idle.stop();
}
// Allyce ("Allyce - Tomb Explorer" by bbbaby999, Sketchfab, CC BY 4.0 — art/3d/allyce/CREDITS.txt) as the explorer.
// Her own clips are pistol locomotion only, so the game's five moves are baked onto her skeleton from the animation
// library (retarget.js), using the old explorer's rig as the source. While she stands or runs, her torch arm keeps the
// torch-carrying pose, as his did. The torch sits in her left hand, upright in her idle pose.
const ALLY_MAP = { Hips_19: ['pelvis', 'spine_01', 'Spine_12'], Spine_12: ['spine_02', 'spine_03', 'Chest_11'], Chest_11: ['spine_03', 'neck_01', 'Neck_10'], Neck_10: ['neck_01', 'Head', 'Head_9'], Head_9: ['Head', null, null],
  ArmL_2: ['upperarm_l', 'lowerarm_l', 'ForeL_1'], ForeL_1: ['lowerarm_l', 'hand_l', 'HandL_0'], HandL_0: ['hand_l', null, null],
  ArmR_5: ['upperarm_r', 'lowerarm_r', 'ForeR_4'], ForeR_4: ['lowerarm_r', 'hand_r', 'HandR_3'], HandR_3: ['hand_r', null, null],
  ThighL_15: ['thigh_l', 'calf_l', 'ShinL_14'], ShinL_14: ['calf_l', 'foot_l', 'FootL_13'], FootL_13: ['foot_l', null, null],
  ThighR_18: ['thigh_r', 'calf_r', 'ShinR_17'], ShinR_17: ['calf_r', 'foot_r', 'FootR_16'], FootR_16: ['foot_r', null, null] };
// Her hair shares a texture atlas with her top, skin and gear, so it is picked by colour in the shader: strongly
// saturated orange (ginger) shifts toward a deep copper red. Skin (less saturated) and the crimson top (already red) stay.
function redderHair(mat) {
  mat.onBeforeCompile = sh => {
    sh.fragmentShader = sh.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>
      { vec3 c = diffuseColor.rgb; float mx = max(c.r, max(c.g, c.b)), mn = min(c.r, min(c.g, c.b)), sat = (mx - mn) / max(mx, 1e-4);
        float hue = (c.g - c.b) / max(mx - mn, 1e-4) / 6.;                             // red is the max channel for these colours
        float ginger = smoothstep(.03, .05, hue) * (1. - smoothstep(.09, .11, hue)) * smoothstep(.62, .75, sat) * step(c.g, c.r) * step(c.b, c.g);   // khaki and skin are less saturated
        vec3 red = vec3(mx, mn + (mx - mn) * .12, mn) * vec3(1., .9, .9);            // same brightness, hue pulled to red
        diffuseColor.rgb = mix(c, red, ginger * .85); }`);
  };
  mat.customProgramCacheKey = () => 'redderHair'; mat.needsUpdate = true;
}
function setupAllyce(source, ally, lib) {
  const src = source.scene, body = ally.scene;
  body.rotation.y = Math.PI;                                      // she is modelled facing -z; turn her to face +z like the old explorer
  hero = new THREE.Group(); hero.add(body);
  hero.updateMatrixWorld(true); const h = new THREE.Box3().setFromObject(body).getSize(new THREE.Vector3()).y;
  hero.scale.setScalar(2.3 / h);                                  // the tomb is built for a 2.3-tall hero
  body.traverse(o => {
    if (!o.isMesh) return;
    o.frustumCulled = false; o.castShadow = true; o.receiveShadow = true;
    const m = o.material;                                          // her materials were unlit: give them a lit, matte finish
    o.material = new THREE.MeshStandardMaterial({ map: m.map, color: 0xffffff, roughness: .78, metalness: 0, transparent: m.transparent, alphaTest: m.alphaTest || 0, side: m.side });
    redderHair(o.material);
  });
  heroRoot = new THREE.Group(); heroRoot.add(hero); scene.add(heroRoot);
  const blob = new THREE.Mesh(new THREE.CircleGeometry(.55, 20), new THREE.MeshBasicMaterial({ color: 0, transparent: true, opacity: .16, depthWrite: false }));
  blob.rotation.x = -Math.PI / 2; blob.position.y = .02; heroRoot.add(blob);
  const clip = n => lib.animations.find(c => c.name === n), ARM = /^(clavicle_r|upperarm_r|lowerarm_r|hand_r)\./;
  const MOVES = { Idle: ['Idle_Torch_Loop', true], Running_A: ['Sprint_Loop', true], Hit_B: ['Hit_Head', false], Death_A: ['Death01', false], Cheer: ['Dance_Loop', false] };
  mixer = new THREE.AnimationMixer(body);
  for (const [name, [n, carries]] of Object.entries(MOVES)) {
    const c = clip(n); if (!c) { console.warn('animation missing:', n); continue; }
    const layers = carries ? [{ clip: c, keep: t => !ARM.test(t) }, { clip: clip('Idle_Torch_Loop'), keep: t => ARM.test(t) }] : [{ clip: c }];
    actions[name] = mixer.clipAction(bakeRetarget(src, body, ALLY_MAP, layers, c.duration, 30, name));
  }
  // the torch, upright in her left fist in the idle pose
  const torch = makeHandTorch(), hand = body.getObjectByName('HandL_0'), fore = body.getObjectByName('ForeL_1');
  if (hand && fore) {
    actions.Idle.play(); mixer.update(0); heroRoot.updateMatrixWorld(true);
    const hp = hand.getWorldPosition(new THREE.Vector3()), along = hp.clone().sub(fore.getWorldPosition(new THREE.Vector3())).normalize();
    scene.add(torch); torch.scale.setScalar(1.28); torch.position.copy(hp).addScaledVector(along, .07);   // the same size in the world as the old explorer's torch
    // the handle carries on from her forearm (tipped a little toward upright), so the flame stays clear of her face in every move
    torch.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), along.clone().lerp(new THREE.Vector3(0, 1, 0), .35).normalize()); hand.attach(torch); actions.Idle.stop();
  } else { torch.position.set(.3, 1.1, 0); hero.add(torch); }
  API._torch = torch; torchObj = torch; torchHome = { parent: torch.parent, p: torch.position.clone(), q: torch.quaternion.clone(), s: torch.scale.clone(), base: torch.userData.rec.base };
  return finishHero();
}
// the loot sack, then hand the scene over from the 2D picture scene
async function finishHero() {
  // the sack of loot he carries out in his free hand when he escapes
  loot = new THREE.Group();
  { const sackM = new THREE.MeshStandardMaterial({ color: 0x5e4a2c, roughness: 1, metalness: 0 }), sack = put(loot, G.ball, sackM, 0, -.16, 0, true); sack.scale.set(.2, .22, .2);
    const neck = put(loot, G.cup, sackM, 0, .06, 0, true); neck.scale.set(.5, .6, .5); const tie = put(loot, G.holderRing, mats.cord, 0, .04, 0); tie.rotation.x = Math.PI / 2; tie.scale.setScalar(.55);
    for (let i = 0; i < 5; i++) { const c = put(loot, G.coin, mats.coin, rnd(-.05, .05), .1 + i * .012, rnd(-.05, .05)); c.rotation.set(rnd(-.8, .8), 0, rnd(-.8, .8)); }
    loot.visible = false; scene.add(loot); }

  resize();
  const dockEl = document.getElementById('dock');   // a second bet row makes the dock taller: re-frame
  if (dockEl) new ResizeObserver(frameAboveDock).observe(dockEl);
  API.reset();
  step(0, 0);
  await new Promise(resolve => setTimeout(resolve, 0));
  if (renderer.compileAsync && renderer.extensions.has('KHR_parallel_shader_compile')) {
    // RenderPass writes to readBuffer. Warm that target only, leaving the
    // unused full-size swap buffer unallocated on the GPU.
    renderer.setRenderTarget(composer?.readBuffer ?? null);
    try { await renderer.compileAsync(scene, camera); }
    finally { renderer.setRenderTarget(null); }
  }
  if (frame.dataset.fallback) { renderer.dispose(); return; }
  // The next rooms enter the frustum during the first run. Their texture
  // uploads otherwise land in the middle of the movement. Keep LOW demand-driven.
  if (quality.profile !== 'LOW') {
    const textures = new Set();
    for (const segment of segs) segment.traverseVisible(o => {
      if (!o.isMesh) return;
      for (const material of [o.material].flat()) {
        for (const value of Object.values(material)) {
          if (value?.isTexture && !value.isRenderTargetTexture && value.image) textures.add(value);
        }
      }
    });
    let slice = performance.now();
    for (const texture of textures) {
      renderer.initTexture(texture);
      if (performance.now() - slice > 10) {
        await new Promise(resolve => setTimeout(resolve, 0));
        slice = performance.now();
      }
    }
  }
  document.dispatchEvent(new CustomEvent('scene3d-progress', { detail: { stage: 'Opening vault', value: .99 } }));
  draw(); // compile and upload before announcing readiness
  if (lost || frame.dataset.fallback) { renderer.dispose(); document.dispatchEvent(new Event('scene3d-failed')); return; }
  addEventListener('resize', () => { resizePending = true; });
  document.dispatchEvent(new Event('scene3d-rendered'));
  // take over from the 2D picture scene
  canvas.style.display = 'block';
  for (const id of ['scenegl', 'scene', 'scene2', 'torch']) { const el = document.getElementById(id); if (el) el.style.display = 'none'; }
  API.ready = true; window.SCENE3D = API; document.dispatchEvent(new Event('scene3d-ready'));
  tick();
}
init().catch(e => { if (signal.aborted) return; startup.abort(); renderer?.dispose(); console.warn('3D scene unavailable — using the 2D scene', e && (e.stack || e.message || e)); document.dispatchEvent(new Event('scene3d-failed')); });
