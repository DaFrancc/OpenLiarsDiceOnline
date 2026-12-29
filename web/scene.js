"use strict";
/*
 * The 3D table. It knows nothing about rules: app.js hands it the current state and it moves things to match.
 *
 * Kept cheap on purpose:
 *  - nothing is drawn unless something is moving, so an idle table costs no battery;
 *  - dice, cups, bands, cards and contact shadows are instanced, one draw call per kind;
 *  - every texture is generated here once, small and tiling, so there is nothing to download;
 *  - resolution and shadows step down by themselves on slow machines.
 */
window.LiarsStage = function (canvas, onMove) {
  const T = window.THREE, TAU = Math.PI * 2, UP = new T.Vector3(0, 1, 0);
  const V = (x, y, z) => new T.Vector3(x, y, z);
  const clamp = (x, a, b) => Math.min(Math.max(x, a), b), mix = (a, b, k) => a + (b - a) * k;
  const smooth = (a, b, x) => { const k = clamp((x - a) / (b - a), 0, 1); return k * k * (3 - 2 * k); };
  const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;

  const renderer = new T.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: "high-performance" });
  renderer.toneMapping = T.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = T.PCFShadowMap;
  renderer.shadowMap.autoUpdate = false;
  const small = Math.min(screen.width, screen.height) < 600;

  /* ---------- Generated textures ---------- */
  const hash = (x, y) => { let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263); h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };
  /** Value noise that tiles every px by py cells. */
  function noise(x, y, px, py) {
    const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0, u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy);
    const at = (i, j) => hash((((x0 + i) % px) + px) % px, (((y0 + j) % py) + py) % py);
    return mix(mix(at(0, 0), at(1, 0), u), mix(at(0, 1), at(1, 1), u), v);
  }
  const fbm = (u, v, px, py, n = 4) => { let s = 0, a = 0.5; for (let i = 0; i < n; i++, px *= 2, py *= 2, a /= 2) s += a * noise(u * px, v * py, px, py); return s; };
  const anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  function texture(data, w, h, srgb, rx = 1, ry = rx) {
    const t = new T.DataTexture(data, w, h);
    t.wrapS = t.wrapT = T.RepeatWrapping; t.repeat.set(rx, ry);
    t.magFilter = T.LinearFilter; t.minFilter = T.LinearMipmapLinearFilter; t.generateMipmaps = true; t.anisotropy = anisotropy;
    if (srgb) t.colorSpace = T.SRGBColorSpace;
    t.needsUpdate = true;
    return t;
  }
  function paint(w, h, rgb, rx, ry) {
    const d = new Uint8Array(w * h * 4);
    for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i += 4) { const c = rgb((x + 0.5) / w, (y + 0.5) / h); d[i] = c[0]; d[i + 1] = c[1]; d[i + 2] = c[2]; d[i + 3] = 255; }
    return texture(d, w, h, true, rx, ry);
  }
  /** Turn a height field into a normal map. */
  function bumps(w, h, height, strength, rx, ry) {
    const f = new Float32Array(w * h), d = new Uint8Array(w * h * 4);
    for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++) f[i++] = height((x + 0.5) / w, (y + 0.5) / h);
    for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i += 4) {
      const nx = (f[y * w + ((x + w - 1) % w)] - f[y * w + ((x + 1) % w)]) * strength, ny = (f[((y + h - 1) % h) * w + x] - f[((y + 1) % h) * w + x]) * strength;
      const l = 127 / Math.hypot(nx, ny, 1);
      d[i] = 128 + nx * l; d[i + 1] = 128 + ny * l; d[i + 2] = 128 + l; d[i + 3] = 255;
    }
    return texture(d, w, h, false, rx, ry);
  }
  const blend = (a, b, k) => [mix(a[0], b[0], k), mix(a[1], b[1], k), mix(a[2], b[2], k)];
  const grain = (u, v) => {
    const warp = fbm(u, v, 3, 4, 3) * 1.6, ring = 0.5 + 0.5 * Math.sin((v * 7 + warp) * TAU);
    return clamp(ring * 0.55 + fbm(u, v, 6, 90, 3) * 0.6 - (noise(u * 24, v * 220, 24, 220) > 0.86 ? 0.35 : 0), 0, 1);
  };
  const wood = (dark, light, rx, ry) => paint(512, 256, (u, v) => blend(dark, light, grain(u, v)), rx, ry);
  /** Pebbled hide: distance to the nearest of a jittered grid of points. */
  const pebble = (u, v, n) => {
    const x = u * n, y = v * n, X = Math.floor(x), Y = Math.floor(y); let a = 9, b = 9;
    for (let j = -1; j < 2; j++) for (let i = -1; i < 2; i++) {
      const cx = (X + i + n) % n, cy = (Y + j + n) % n, d = Math.hypot(X + i + hash(cx, cy) - x, Y + j + hash(cx + 71, cy + 13) - y);
      if (d < a) { b = a; a = d; } else if (d < b) b = d;
    }
    return smooth(0.02, 0.35, b - a);
  };

  /* ---------- Materials ---------- */
  const standard = (o) => new T.MeshStandardMaterial(o), physical = (o) => new T.MeshPhysicalMaterial(o);
  const nap = (u, v) => 0.6 * fbm(u, v, 7, 4, 4) + 0.5 * fbm(u, v, 24, 9, 3); // where a hand has brushed it one way or the other
  const felt = physical({ roughness: 0.92, sheen: 1, sheenRoughness: 0.42, sheenColor: new T.Color(0x2c6a4a), envMapIntensity: 0.7,
    map: paint(512, 512, (u, v) => { const k = 0.88 + 0.17 * smooth(0.3, 0.75, nap(u, v)) + 0.14 * (noise(u * 256, v * 256, 256, 256) - 0.5); return [10 * k, 62 * k, 40 * k]; }),
    normalMap: bumps(512, 512, (u, v) => 0.5 * noise(u * 256, v * 256, 256, 256) + 0.7 * nap(u, v), 0.55) });
  const rail = physical({ map: wood([50, 28, 17], [116, 72, 43], 9, 0.55), roughness: 0.5, clearcoat: 0.45, clearcoatRoughness: 0.32 });
  const leather = physical({ color: 0xffffff, roughness: 0.52, clearcoat: 0.25, clearcoatRoughness: 0.5,
    map: paint(256, 256, (u, v) => { const k = 0.62 + 0.5 * fbm(u, v, 5, 5, 4) + 0.1 * pebble(u, v, 64); return [205 * k, 196 * k, 186 * k]; }, 4, 2),
    normalMap: bumps(256, 256, (u, v) => pebble(u, v, 64) + 0.6 * fbm(u, v, 8, 8), 0.6, 4, 2) });
  /** One leather per player: tan, navy, oxblood, black, plum, olive, teal, rust. */
  const DYES = [0xa85a2a, 0x24406e, 0x7a1a22, 0x25211f, 0x56305f, 0x6b6a2c, 0x1d6468, 0xb8862f].map((c) => new T.Color(c));
  const brass = standard({ color: 0xb99150, metalness: 1, roughness: 0.36 });
  function drawn(w, h, draw) {
    const c = document.createElement("canvas"); c.width = w; c.height = h; draw(c.getContext("2d"), w, h);
    const t = new T.CanvasTexture(c); t.colorSpace = T.SRGBColorSpace; t.anisotropy = anisotropy; return t;
  }
  const softDot = drawn(64, 64, (g) => { const r = g.createRadialGradient(32, 32, 4, 32, 32, 32); r.addColorStop(0, "#fff"); r.addColorStop(0.45, "#888"); r.addColorStop(1, "#000"); g.fillStyle = r; g.fillRect(0, 0, 64, 64); });

  /* ---------- Dice ---------- */
  // Relative sizes follow real ones (16 mm dice, 9 cm cups): a cup is about four dice wide inside, so a whole hand fits under it.
  const DIE = 0.3, TILE = small ? 128 : 192, AW = TILE * 3, AH = TILE * 2;
  const SIDES = [2, 5, 1, 6, 3, 4]; // the number on +x, -x, +y, -y, +z, -z: opposite sides make seven
  const PIPS = { 1: [[0, 0]], 2: [[-1, -1], [1, 1]], 3: [[-1, -1], [0, 0], [1, 1]], 4: [[-1, -1], [1, -1], [-1, 1], [1, 1]], 5: [[-1, -1], [1, -1], [0, 0], [-1, 1], [1, 1]], 6: [[-1, -1], [-1, 0], [-1, 1], [1, -1], [1, 0], [1, 1]] };
  const pipDistance = (n, u, v) => { let d = 9; for (const [x, y] of PIPS[n]) d = Math.min(d, Math.hypot(u - 0.5 - x * 0.235, v - 0.5 - y * 0.235) / (n === 1 ? 0.112 : 0.08)); return d; };
  const tileAt = (u, v) => [Math.floor(u * 3) + 3 * Math.floor(v * 2), (u * 3) % 1, (v * 2) % 1];
  const pipMap = new Float32Array(AW * AH);
  for (let y = 0, i = 0; y < AH; y++) for (let x = 0; x < AW; x++) { const [k, u, v] = tileAt((x + 0.5) / AW, (y + 0.5) / AH); pipMap[i++] = pipDistance(SIDES[k], u, v); }
  const dicePaint = texture(new Uint8Array(AW * AH * 4), AW, AH, true);
  let redNow = null;
  /** Colour the pips. `red` says which numbers are wild (0 for none, 7 for all of them, used for pictures). */
  function inkPips(red) {
    if (redNow === red) return;
    redNow = red;
    const d = dicePaint.image.data;
    for (let y = 0, i = 0, j = 0; y < AH; y++) for (let x = 0; x < AW; x++, i++, j += 4) {
      const k = Math.floor(x / TILE) + 3 * Math.floor(y / TILE), wild = red === 7 || SIDES[k] === red, p = pipMap[i];
      const s = 1 - smooth(0.9, 1.04, p), m = 0.94 + 0.08 * noise(x / 40, y / 40, 99, 99) - 0.1 * (1 - smooth(1, 1.25, p));
      const ink = wild ? [132, 18, 20] : [24, 14, 14];
      d[j] = mix(236 * m, ink[0], s); d[j + 1] = mix(219 * m, ink[1], s); d[j + 2] = mix(184 * m, ink[2], s); d[j + 3] = 255;
    }
    dicePaint.needsUpdate = true;
  }
  const bone = physical({ map: dicePaint, roughness: 0.38, clearcoat: 0.22, clearcoatRoughness: 0.3,
    normalMap: bumps(AW, AH, (u, v) => { const [k, a, b] = tileAt(u, v), p = pipDistance(SIDES[k], a, b); return p < 1 ? -Math.sqrt(1 - p * p) : 0; }, TILE / 26) });
  const dieShape = new T.RoundedBoxGeometry(DIE, DIE, DIE, 3, DIE * 0.13);
  {
    const p = dieShape.attributes.position, uv = dieShape.attributes.uv, per = p.count / 6;
    for (let i = 0; i < p.count; i++) {
      const k = Math.floor(i / per), a = k < 2 ? p.getZ(i) : p.getX(i), b = k === 2 || k === 3 ? p.getZ(i) : p.getY(i);
      uv.setXY(i, ((k % 3) + clamp(a / DIE + 0.5, 0.02, 0.98)) / 3, (Math.floor(k / 3) + clamp(b / DIE + 0.5, 0.02, 0.98)) / 2);
    }
  }
  const NORMALS = [V(1, 0, 0), V(-1, 0, 0), V(0, 1, 0), V(0, -1, 0), V(0, 0, 1), V(0, 0, -1)];
  /** The turn that puts `face` on top, spun by `yaw`. */
  const facing = (face, yaw) => new T.Quaternion().setFromAxisAngle(UP, yaw).multiply(new T.Quaternion().setFromUnitVectors(NORMALS[SIDES.indexOf(face)], UP));

  /* ---------- Shapes ---------- */
  const lathe = (pts, seg = 48) => {
    const g = new T.LatheGeometry(pts.map(([x, y]) => new T.Vector2(x, y)), seg), uv = g.attributes.uv, at = [0], n = pts.length;
    for (let j = 1; j < n; j++) at[j] = at[j - 1] + Math.hypot(pts[j][0] - pts[j - 1][0], pts[j][1] - pts[j - 1][1]);
    for (let i = 0; i < uv.count; i++) uv.setY(i, at[i % n] / 1.55); // texture by real distance, so the grain isn't stretched
    return g;
  };
  const CUP_H = 1.24; let CUP = 1.52; // grows a little when the rules hand out more dice
  // Mouth down, standing at y = 0.
  const cupShape = (() => {
    const side = lathe([[0.47, 0.03], [0.5, 0], [0.55, 0.02], [0.56, 0.07], [0.535, 0.12], [0.462, 1.12], [0.457, 1.165], [0.442, 1.2], [0.418, 1.226], [0.385, CUP_H]], small ? 32 : 56);
    const top = new T.CircleGeometry(0.386, small ? 32 : 56), p = top.attributes.position; top.rotateX(-Math.PI / 2); top.translate(0, CUP_H, 0);
    for (let i = 0; i < p.count; i++) top.attributes.uv.setXY(i, p.getX(i) / 3.1, p.getZ(i) / 1.55); // flat leather, no streaks to the middle
    const N = side.attributes.normal, rows = 10; for (let i = rows - 1; i < N.count; i += rows) N.setXYZ(i, 0, 1, 0); // no edge where the two meet
    return T.mergeGeometries([side, top]);
  })();
  const bandShape = T.mergeGeometries([[0.529, 0.17], [0.468, 1.04]].map(([r, y]) => { const g = new T.TorusGeometry(r, 0.013, 8, small ? 32 : 48); g.rotateX(Math.PI / 2); g.translate(0, y, 0); return g; }));
  /** The table edge: an ellipse squared off a little (n = 2 is a true ellipse), so a narrow table still has room at its ends. */
  let N = 2.4;
  const edge = (a, b, t) => { const c = Math.cos(t), s = Math.sin(t), r = (Math.abs(c / a) ** N + Math.abs(s / b) ** N) ** (-1 / N); return [c * r, s * r]; };
  /** Sweep a profile of [outward, up] points around the edge. */
  function sweep(a, b, profile, segs = small ? 112 : 160) {
    const pos = [], uv = [], idx = [], n = profile.length; let run = 0; const lens = profile.map((p, i) => (run += i ? Math.hypot(p[0] - profile[i - 1][0], p[1] - profile[i - 1][1]) : 0));
    for (let i = 0; i <= segs; i++) {
      const t = (i / segs) * TAU, [x, z] = edge(a, b, t), [x1, z1] = edge(a, b, t + 0.001), l = Math.hypot(x1 - x, z1 - z), nx = (z1 - z) / l, nz = (x - x1) / l;
      profile.forEach(([o, y], j) => { pos.push(x + nx * o, y, z + nz * o); uv.push(i / segs, lens[j]); });
      if (i < segs) for (let j = 0; j < n - 1; j++) { const p = i * n + j, q = p + n; idx.push(p, q, p + 1, q, q + 1, p + 1); }
    }
    const g = new T.BufferGeometry();
    g.setAttribute("position", new T.BufferAttribute(new Float32Array(pos), 3)); g.setAttribute("uv", new T.BufferAttribute(new Float32Array(uv), 2)); g.setIndex(idx);
    g.computeVertexNormals();
    const R = g.attributes.normal; // hide the seam
    for (let j = 0; j < n; j++) { const e = segs * n + j, m = V(R.getX(j) + R.getX(e), R.getY(j) + R.getY(e), R.getZ(j) + R.getZ(e)).normalize(); R.setXYZ(j, m.x, m.y, m.z); R.setXYZ(e, m.x, m.y, m.z); }
    return g;
  }

  /* ---------- Scene ---------- */
  const scene = new T.Scene();
  scene.background = new T.Color(0x0b0a08);
  const camera = new T.PerspectiveCamera(30, 1, 0.2, 60);
  {
    // A little room of glowing panels, used only for reflections.
    const room = new T.Scene(), glow = (c, k, w, h, at) => { const m = new T.Mesh(new T.BoxGeometry(w, h, 0.1), new T.MeshBasicMaterial({ color: new T.Color(c).multiplyScalar(k) })); m.position.set(...at); m.lookAt(0, 0, 0); room.add(m); };
    room.add(new T.Mesh(new T.SphereGeometry(20, 16, 12), new T.MeshBasicMaterial({ color: 0x1a0d09, side: T.BackSide })));
    glow(0xffd9a0, 5, 6, 6, [2, 10, -3]); glow(0xffb066, 3.5, 3, 5, [-11, 4, 3]); glow(0xff9a50, 2.5, 2.5, 5, [10, 3, -5]); glow(0x88a8d8, 1.6, 6, 3, [0, 5, 13]); glow(0xffc890, 2, 8, 1.2, [0, 3, -12]);
    const pm = new T.PMREMGenerator(renderer);
    scene.environment = pm.fromScene(room, 0.03).texture;
    scene.environmentIntensity = 0.95;
    pm.dispose();
  }
  const lamp = new T.SpotLight(0xffe2c2, 440, 0, 0.66, 0.8, 2);
  lamp.position.set(1.6, 10.5, 1.2); lamp.castShadow = true;
  lamp.shadow.mapSize.setScalar(small ? 1024 : 2048); lamp.shadow.camera.near = 5; lamp.shadow.camera.far = 16; lamp.shadow.bias = -0.0004; lamp.shadow.normalBias = 0.02; lamp.shadow.radius = 3.5;
  const fill = new T.DirectionalLight(0x9db8e8, 0.35); fill.position.set(-5, 5, 8);
  scene.add(lamp, lamp.target, fill, new T.AmbientLight(0xffc9a0, 0.12));

  const many = (geo, mat, n, cast = true) => { const m = new T.InstancedMesh(geo, mat, n); m.instanceMatrix.setUsage(T.DynamicDrawUsage); m.count = 0; m.castShadow = cast; m.receiveShadow = cast; m.frustumCulled = false; scene.add(m); return m; };
  const diceMesh = many(dieShape, bone, 56), cupMesh = many(cupShape, leather, 6), bandMesh = many(bandShape, brass, 6);
  diceMesh.setColorAt(0, new T.Color(1, 1, 1));
  leather.side = 2; // the inside shows when a cup is lifted
  const CARD_L = DIE * 5.4, CARD_W = DIE * 3.87; // true to size: 88 by 63 mm next to a 16 mm die
  const cardShape = new T.BoxGeometry(CARD_W, 0.008, CARD_L);
  const cardBack = drawn(128, 184, (g, w, h) => {
    g.fillStyle = "#efe3c8"; g.fillRect(0, 0, w, h); g.fillStyle = "#1f3044"; g.fillRect(8, 8, w - 16, h - 16); g.strokeStyle = "#c9a04e"; g.lineWidth = 2; g.strokeRect(14, 14, w - 28, h - 28);
    for (let y = 26; y < h - 20; y += 15) for (let x = 26; x < w - 20; x += 15) { g.save(); g.translate(x, y); g.rotate(Math.PI / 4); g.strokeRect(-4, -4, 8, 8); g.restore(); }
  });
  const cardMesh = many(cardShape, standard({ roughness: 0.5, map: cardBack }), 30);
  // The card you shield your dice with. Unlike the others it is a real sheet that bends.
  const cardFace = drawn(256, 368, (g, w, h) => {
    const spade = (x, y, k) => { g.save(); g.translate(x, y); g.scale(k, k); g.beginPath(); g.moveTo(0, -50); g.bezierCurveTo(12, -22, 46, -6, 46, 20); g.bezierCurveTo(46, 44, 14, 46, 5, 26); g.quadraticCurveTo(6, 44, 18, 52); g.lineTo(-18, 52); g.quadraticCurveTo(-6, 44, -5, 26); g.bezierCurveTo(-14, 46, -46, 44, -46, 20); g.bezierCurveTo(-46, -6, -12, -22, 0, -50); g.fill(); g.restore(); };
    g.fillStyle = "#f1e7d0"; g.fillRect(0, 0, w, h); g.strokeStyle = "#b9a273"; g.lineWidth = 2; g.strokeRect(12, 12, w - 24, h - 24);
    g.fillStyle = "#1b1a1c"; spade(w / 2, h / 2, 1.25);
    for (const r of [0, Math.PI]) { g.save(); g.translate(w / 2, h / 2); g.rotate(r); g.font = "bold 40px Georgia, serif"; g.textAlign = "center"; g.fillText("A", -w / 2 + 36, -h / 2 + 54); spade(-w / 2 + 36, -h / 2 + 78, 0.3); g.restore(); }
  });
  const NU = 22, NV = 14, sheet = new T.PlaneGeometry(CARD_L, CARD_W, NU, NV), cover = new T.Group();
  { // the long side bends, so the art is turned a quarter
    const u = sheet.attributes.uv; for (let i = 0; i < u.count; i++) { const a = u.getX(i), b = u.getY(i); u.setXY(i, b, 1 - a); }
    const flatXY = sheet.attributes.position.array.slice(), at = sheet.attributes.position;
    for (const [map, side] of [[cardFace, 0], [cardBack, 1]]) { const m = new T.Mesh(sheet, standard({ map, side, roughness: 0.5 })); m.material.shadowSide = 2; m.castShadow = !side; m.receiveShadow = true; m.frustumCulled = false; cover.add(m); }
    cover.visible = false; scene.add(cover);
    const free = Array.from({ length: at.count }, () => V(0, 0, 0)), real = free.map((p) => p.clone()), step = V(0, 0, 0);
    /**
     * Hold the straight sheet at `p`, turned by `q`, then lay it against the table: from where it is held outwards, wherever it
     * would sink in, it bends and runs along the surface instead, keeping its length.
     */
    cover.bend = (p, q, floor, toward) => {
      const ROUND = 0.6; // no fold tighter than this
      for (let i = 0; i < at.count; i++) free[i].set(flatXY[i * 3], flatXY[i * 3 + 1], 0).applyQuaternion(q).add(p);
      const lay = (from, to) => {
        step.subVectors(free[to], free[from]); const len = step.length(), rise = clamp((real[from].y - floor) / ROUND, 0, 1), slope = -Math.sqrt(rise * (2 - rise)); step.divideScalar(len);
        if (step.y < slope) { let h = Math.hypot(step.x, step.z); if (h < 0.05) { step.addScaledVector(toward, 0.05); h = Math.hypot(step.x, step.z); } const k = Math.sqrt(1 - slope * slope) / h; step.set(step.x * k, slope, step.z * k); }
        real[to].copy(real[from]).addScaledVector(step, len); real[to].y = Math.max(real[to].y, floor);
      };
      const id = (u, v) => v * (NU + 1) + u, mu = NU / 2, mv = 3, mid = id(mu, mv); // held near the top edge
      real[mid].copy(free[mid]); real[mid].y = Math.max(real[mid].y, floor);
      for (let i = 1; i <= mu; i++) { lay(id(mu + i - 1, mv), id(mu + i, mv)); lay(id(mu - i + 1, mv), id(mu - i, mv)); }
      for (let u = 0; u <= NU; u++) { for (let v = mv; v < NV; v++) lay(id(u, v), id(u, v + 1)); for (let v = mv; v > 0; v--) lay(id(u, v), id(u, v - 1)); }
      for (let i = 0; i < at.count; i++) at.setXYZ(i, real[i].x, real[i].y, real[i].z);
      at.needsUpdate = true; sheet.computeVertexNormals();
    };
  }
  const flat = new T.PlaneGeometry(1, 1); flat.rotateX(-Math.PI / 2);
  const shade = many(flat, new T.MeshBasicMaterial({ color: 0, alphaMap: softDot, transparent: true, opacity: 0.62, depthWrite: false }), 70, false);
  const glowMesh = many(flat, new T.MeshBasicMaterial({ map: drawn(128, 128, (g) => { g.shadowColor = "#e8b765"; g.shadowBlur = 14; g.strokeStyle = "#e8b765"; g.lineWidth = 11; g.beginPath(); g.roundRect(27, 27, 74, 74, 18); g.stroke(); }), transparent: true, opacity: 0.85, depthWrite: false }), 56, false);
  const turnRing = new T.Mesh(flat, new T.MeshBasicMaterial({ map: drawn(256, 256, (g) => { g.shadowColor = "#e8b765"; g.shadowBlur = 16; g.strokeStyle = "#e8b765"; g.lineWidth = 9; g.beginPath(); g.arc(128, 128, 100, 0, TAU); g.stroke(); g.stroke(); }), transparent: true, depthWrite: false }));
  turnRing.position.y = 0.012; turnRing.scale.setScalar(2.2); turnRing.visible = false; scene.add(turnRing);

  let A = 0, B = 0, table = null;
  const stopLight = standard({ color: 0x1a0d08, side: 2 }); // keeps dice shadows from falling through the table
  function buildTable(a, b, n) {
    if (table && A === a && B === b) return;
    A = a; B = b; N = n;
    if (table) { scene.remove(table); table.traverse((m) => m.geometry?.dispose()); }
    table = new T.Group();
    const top = new T.CircleGeometry(1, 96); top.rotateX(-Math.PI / 2);
    const p = top.attributes.position;
    for (let i = 0; i < p.count; i++) { if (i) { const [x, z] = edge(a, b, Math.atan2(p.getZ(i), p.getX(i))); p.setXYZ(i, x, 0, z); } top.attributes.uv.setXY(i, p.getX(i) * 0.2, p.getZ(i) * 0.2); }
    const add = (g, m, cast) => { const e = new T.Mesh(g, m); e.receiveShadow = true; e.castShadow = !!cast; table.add(e); };
    add(top, felt);
    const under = top.clone(); under.translate(0, -0.45, 0); add(under, stopLight, true);
    add(sweep(a, b, [[-0.06, -0.02], [-0.05, 0.05], [0, 0.11], [0.08, 0.145], [0.2, 0.15], [0.3, 0.12], [0.36, 0.04], [0.37, -0.06], [0.33, -0.14], [0.3, -0.2], [0.33, -0.27], [0.33, -0.46], [0.24, -0.52], [-0.5, -0.52]]), rail, true);
    add(sweep(a, b, [[0.115, 0.146], [0.12, 0.158], [0.15, 0.16], [0.155, 0.147]]), brass);
    add(sweep(a * 0.62, b * 0.62, [[0, 0.003], [0.028, 0.003]]), standard({ color: 0xc79a45, roughness: 0.8, transparent: true, opacity: 0.75 }));
    add(sweep(a * 0.62 - 0.07, b * 0.62 - 0.07, [[0, 0.003], [0.01, 0.003]]), standard({ color: 0xc79a45, roughness: 0.8, transparent: true, opacity: 0.6 }));
    scene.add(table);
  }

  /* ---------- Movement ---------- */
  const moves = new Map();
  let frame = 0, dirty = false, shadows = true, last = 0, slow = 0, seen = 0;
  const wake = () => { dirty = true; frame ||= requestAnimationFrame(tick); };
  /** Run `step(0..1)` over time. A new move for the same thing replaces the old one. */
  function move(key, ms, delay, step, done) {
    if (calm) { step(1); done?.(); moves.delete(key); return wake(); }
    moves.set(key, { start: performance.now() + delay, ms, step, done }); wake();
  }
  const ease = (k) => 1 - (1 - k) ** 3, inOut = (k) => k * k * (3 - 2 * k);
  function tick(now) {
    frame = 0;
    now = performance.now();
    for (const [key, m] of moves) {
      const k = (now - m.start) / m.ms;
      if (k < 0) continue;
      m.step(Math.min(k, 1));
      if (k >= 1) { if (moves.get(key) === m) moves.delete(key); m.done?.(); }
    }
    if (hidden) return;
    write();
    renderer.shadowMap.needsUpdate = shadows;
    renderer.render(scene, camera);
    dirty = false;
    if (dirty || moves.size) {
      // Only steady movement says anything about speed.
      if (last && now - last < 400) { seen++; slow += now - last; if (seen === 40) { if (slow / seen > 27) easeOff(); seen = slow = 0; } }
      last = now; frame ||= requestAnimationFrame(tick);
    } else last = 0;
  }
  /** Too slow: draw fewer pixels first, then stop recalculating shadows softly. */
  let ratio = Math.min(devicePixelRatio || 1, small ? 2 : 1.75);
  function easeOff() {
    if (window.LIARS_FIXED_QUALITY) return;
    if (ratio > 1) { ratio = Math.max(1, ratio - 0.35); resize(); }
    else if (lamp.shadow.mapSize.x > 512) { lamp.shadow.mapSize.setScalar(512); lamp.shadow.map?.dispose(); lamp.shadow.map = null; }
    else if (ratio > 0.7) { ratio = 0.7; resize(); }
  }
  /* ---------- Things on the table ---------- */
  const things = { dice: new Map(), cups: new Map() };
  let decks = [], hidden = true, seats = [], anchors = { seats: {}, mine: [], centre: { x: 0, y: 0 } };
  const M = new T.Matrix4(), S1 = V(1, 1, 1), tint = new T.Color(), flatQ = new T.Quaternion();
  function write() {
    let n = 0, s = 0, g = 0;
    const blot = (x, z, r, lift) => { const k = r * (1 + lift * 0.7); shade.setMatrixAt(s++, M.compose(V(x, 0.006, z), flatQ, V(k, 1, k))); };
    for (const d of things.dice.values()) {
      if (d.size < 0.01) continue;
      diceMesh.setMatrixAt(n, M.compose(d.p, d.q, S1.setScalar(d.size))); diceMesh.setColorAt(n++, tint.setScalar(d.tone));
      if (d.p.y < 0.9) blot(d.p.x, d.p.z, DIE * 1.75 * d.size * (1 - clamp(d.p.y - DIE / 2, 0, 0.9)), Math.max(d.p.y - DIE / 2, 0));
      if (d.glow > 0.01) glowMesh.setMatrixAt(g++, M.compose(V(d.p.x, 0.014, d.p.z), d.yawQ, V(DIE * 1.95 * d.glow, 1, DIE * 1.95 * d.glow)));
    }
    S1.setScalar(1);
    diceMesh.count = n; glowMesh.count = g; n = 0;
    for (const c of things.cups.values()) {
      M.compose(c.p, c.q, S1.setScalar(CUP)); cupMesh.setMatrixAt(n, M); cupMesh.setColorAt(n, c.dye); bandMesh.setMatrixAt(n++, M);
      if (c.p.y < 0.7) blot(c.p.x, c.p.z, 1.7 * CUP * Math.max(1 - c.p.y, 0), c.p.y);
    }
    S1.setScalar(1);
    cupMesh.count = bandMesh.count = n;
    n = 0;
    for (const d of decks) for (let i = 0; i < d.n && n < 30; i++) cardMesh.setMatrixAt(n++, M.compose(V(d.x + i * 0.2, 0.012 + i * 0.013, d.z - i * 0.03), new T.Quaternion().setFromAxisAngle(UP, d.yaw - i * 0.16), S1));
    cardMesh.count = n; shade.count = s;
    for (const m of [diceMesh, cupMesh, bandMesh, cardMesh, shade, glowMesh]) m.instanceMatrix.needsUpdate = true;
    diceMesh.instanceColor.needsUpdate = true; if (cupMesh.instanceColor) cupMesh.instanceColor.needsUpdate = true;
  }

  const jitter = (key, n) => hash(key.split("").reduce((a, c) => (a * 31 + c.charCodeAt(0)) | 0, 7), n) - 0.5;
  const layouts = new Map();
  let luck = Math.random(); // every roll falls differently
  const touching = (a, b) => { // two square dice seen from above
    const h = DIE * 0.53, dx = b.x - a.x, dz = b.z - a.z;
    for (const t of [a.yaw, b.yaw]) for (const w of [t, t + Math.PI / 2]) {
      const ux = Math.cos(w), uz = -Math.sin(w), reach = (y) => h * (Math.abs(Math.cos(w - y)) + Math.abs(Math.sin(w - y)));
      if (Math.abs(dx * ux + dz * uz) > reach(a.yaw) + reach(b.yaw)) return false;
    }
    return true;
  };
  /** How `n` dice happen to lie under a cup: random spots, random turns, never overlapping, never poking out. */
  function scatter(key, n) {
    key += "*" + n + "*" + CUP;
    let best = layouts.get(key);
    if (best) return best;
    const seed = Math.floor((jitter(key, 1) + 0.5) * 1e9), room = 0.47 * CUP - DIE * 0.72; let c = 0; best = [];
    const rnd = () => hash(seed + (c++ % 65536), 7 + (c >> 16));
    for (let round = 0; round < 400 && best.length < n; round++) {
      const got = [];
      for (let i = 0; i < 60 && got.length < n; i++) {
        const r = room * Math.sqrt(rnd()), t = rnd() * TAU, d = { x: Math.cos(t) * r, z: Math.sin(t) * r, yaw: rnd() * TAU };
        if (!got.some((o) => touching(o, d))) got.push(d);
      }
      if (got.length > best.length) best = got;
    }
    while (best.length < n) { const t = best.length * 2.4; best.push({ x: Math.cos(t) * room, z: Math.sin(t) * room, yaw: t }); }
    if (layouts.size > 200) layouts.clear();
    layouts.set(key, best);
    return best;
  }
  /** Move a die to where it belongs. */
  function sendDie(key, face, x, z, o = {}) {
    let d = things.dice.get(key);
    const yaw = o.yaw ?? TAU * jitter(key, 1), q = facing(face, yaw), size = o.size || 1, y = (DIE * size) / 2 + (o.lift || 0), fresh = !d;
    if (!d) things.dice.set(key, (d = { p: o.from ? o.from.clone() : V(x, y, z), q: q.clone(), size: o.from ? size : 0, tone: 1, glow: 0, yawQ: new T.Quaternion() }));
    const same = !fresh && d.face === face && d.to?.x === x && d.to?.z === z && d.to?.y === y && d.toSize === size && d.yaw === yaw;
    if (same) return d;
    const turned = d.face !== face || o.from, p0 = o.from ? o.from.clone() : d.p.clone(), q0 = d.q.clone(), s0 = fresh ? size : d.size, to = V(x, y, z);
    Object.assign(d, { face, to, toSize: size, yaw }); d.yawQ.setFromAxisAngle(UP, yaw);
    const travel = V(x - p0.x, 0, z - p0.z), axis = travel.lengthSq() > 0.01 ? V(travel.z, 0, -travel.x).normalize() : V(1, 0, 0.3).normalize(), spin = turned && o.spin !== false ? -(TAU * (1.25 + jitter(key, 5) * 0.6)) : 0, hop = o.spin === false ? 0 : o.from ? 0.75 : turned ? 0.9 : o.hop || 0, roll = new T.Quaternion();
    if (!o.ms) { d.p.copy(to); d.q.copy(q); d.size = size; moves.delete(key); return d; }
    move(key, o.ms, o.delay || 0, (k) => {
      const e = ease(k), bounce = hop * Math.abs(Math.cos(k * Math.PI * (turned ? 2.5 : 1) - (turned ? 0 : Math.PI / 2))) * (1 - k) ** 1.3;
      d.size = mix(s0, size, e); d.p.lerpVectors(p0, to, e); d.p.y = mix(p0.y, y, Math.min(1, e * 1.6)) + bounce;
      if (spin) d.q.copy(q).premultiply(roll.setFromAxisAngle(axis, spin * (1 - e))); else d.q.slerpQuaternions(q0, q, e);
    });
    return d;
  }
  function light(d, tone, glow, delay) {
    if (d.want === tone + "/" + glow) return;
    d.want = tone + "/" + glow;
    const t0 = d.tone, g0 = d.glow;
    if (delay == null) { d.tone = tone; d.glow = glow; return; }
    move("light" + [...things.dice].find(([, x]) => x === d)[0], 320, delay, (k) => { d.tone = mix(t0, tone, k); d.glow = mix(g0, glow, k) * (1 + Math.sin(k * Math.PI) * 0.5); });
  }
  const FLAT = new T.Quaternion();
  function sendCup(id, x, z, ms, delay = 0, arc = 0, done) {
    let c = things.cups.get(id);
    if (!c) things.cups.set(id, (c = { p: V(x, 0, z), q: new T.Quaternion(), at: "", dye: DYES[(dyes[id] || 0) % DYES.length] }));
    const at = `${x.toFixed(2)}/${z.toFixed(2)}`;
    if (c.at === at && !c.tip) return c;
    c.at = at; c.goal = 0;
    if (!ms) { c.p.set(x, 0, z); c.q.identity(); c.tip = 0; moves.delete("cup" + id); return c; }
    const q0 = c.q.clone(); c.tip = 0;
    const p0 = c.p.clone(), to = V(x, 0, z), tip = new T.Quaternion(), side = V(to.z - p0.z, 0, p0.x - to.x).normalize();
    move("cup" + id, ms, delay, (k) => { const e = inOut(k); c.p.lerpVectors(p0, to, inOut(clamp(k * 1.5 - 0.35, 0, 1))); c.p.y = Math.sin(e * Math.PI) * arc; c.q.slerpQuaternions(q0, FLAT, e).premultiply(tip.setFromAxisAngle(side, arc ? -Math.sin(e * Math.PI) * 0.4 : 0)); }, done);
    return c;
  }
  /** Tip the cup back on its far edge, so its owner can peek under the front; 0 sets it down again. */
  const TIP = 0.7, TWIST = 0.34; // how far it tips, and a slight turn so one corner leads
  function tipCup(id, x, z, tip, ms, done) {
    const c = things.cups.get(id) || sendCup(id, x, z, 0), from = c.tip || 0;
    if (from === tip && !moves.has("cup" + id)) { done?.(); return; }
    if (c.goal === tip && moves.has("cup" + id)) return;
    c.goal = tip; c.at = `${x.toFixed(2)}/${z.toFixed(2)}`;
    const r = 0.56 * CUP, hinge = V(x - Math.sin(TWIST) * r, 0, z - Math.cos(TWIST) * r), ax = V(Math.cos(TWIST), 0, -Math.sin(TWIST));
    const pose = (a) => { c.tip = a; c.q.setFromAxisAngle(ax, -a); c.p.set(x, 0, z).sub(hinge).applyQuaternion(c.q).add(hinge); };
    if (!ms) { moves.delete("cup" + id); pose(tip); return; }
    move("cup" + id, ms, tip ? 140 : 0, (k) => pose(mix(from, tip, tip ? ease(k) : k * k)), done);
  }
  /** Rattle the cup on the velvet, then slam it down. */
  function shake(id, x, z, delay, done) {
    const c = sendCup(id, x, z, 0), seed = jitter(String(id), 3), tip = new T.Quaternion(), ax = V(0.8, 0, 0.6 + seed).normalize();
    c.p.y = 0;
    move("cup" + id, 820, delay, (k) => {
      const up = k < 0.2 ? ease(k / 0.2) : k < 0.82 ? 1 : 1 - ((k - 0.82) / 0.18) ** 2, r = Math.sin(k * 46 + seed * 5) * up;
      c.p.set(x + r * 0.2, up * 0.12 + Math.abs(r) * 0.06, z + Math.cos(k * 39) * up * 0.13); c.q.copy(tip.setFromAxisAngle(ax, r * 0.16));
    }, done);
  }

  /** Your cover card: 0 lies beside your cup, 1 stands behind your dice, pressed against the table so it bends. */
  const REST = V(0, 0, 0), restQ = new T.Quaternion(), GUARD = V(0, 0, 0), guardQ = new T.Quaternion(), OUTWARD = V(0, 0, 1), coverP = V(0, 0, 0), coverQ = new T.Quaternion();
  Object.assign(cover, { t: 0, goal: 0, floor: 0.008 });
  function poseCover(t, press = 0) {
    cover.t = t;
    coverP.lerpVectors(REST, GUARD, t); coverP.y += Math.sin(t * Math.PI) * 0.1 - press;
    coverQ.slerpQuaternions(restQ, guardQ, t);
    cover.bend(coverP, coverQ, mix(REST.y, cover.floor, t), OUTWARD);
  }
  function sendCover(x, z, yaw, stack, mid, up, ms) {
    const basis = (q, ex, ey, ez) => q.setFromRotationMatrix(M.makeBasis(ex, ey, ez));
    REST.set(x + stack * 0.2, 0.014 + stack * 0.013, z - stack * 0.03);
    cover.floor = stack ? 0.02 + stack * 0.013 : 0.008; // on top of your other cards
    const long = V(0, 0, -1).applyAxisAngle(UP, yaw - stack * 0.16), down = V(0, -1, 0);
    basis(restQ, long, V(0, 0, 0).crossVectors(down, long), down);
    const a = wide ? 1.05 : 0.98, r = 0.56 * CUP + (wide ? 0.42 : 0.34), slide = wide ? 0 : 0.36; // to the right and behind, where the cup leaves a gap
    // Pressed down harder than it is tall, so its foot bends away along the felt; the top leans over the dice.
    GUARD.set(mid.x + Math.sin(a) * r - Math.cos(a) * slide, CARD_W / 2 - 0.26, mid.z - Math.cos(a) * r - Math.sin(a) * slide);
    const inward = V(-Math.sin(a), 0, Math.cos(a)).applyAxisAngle(V(Math.cos(a), 0, Math.sin(a)), 0.12), along = V(0, 0, 0).crossVectors(UP, inward).normalize();
    OUTWARD.copy(inward).setY(0).normalize().negate();
    basis(guardQ, along, V(0, 0, 0).crossVectors(inward, along), inward);
    cover.visible = true;
    const goal = up ? 1 : 0;
    if (!ms) { moves.delete("cover"); cover.goal = goal; poseCover(goal); return; }
    if (moves.has("cover") ? cover.goal === goal : cover.t === goal) { if (!moves.has("cover")) poseCover(goal); return; }
    cover.goal = goal;
    const from = cover.t;
    // Its edge drags over the felt on the way, then it is pressed down and springs back a little.
    move("cover", up ? 820 : 620, up ? 0 : 60, (k) => {
      const q = clamp(k / 0.6, 0, 1), spring = k > 0.5 ? Math.sin((k - 0.5) * 24) * (1 - k) ** 1.5 * 0.42 : 0;
      poseCover(mix(from, goal, inOut(q)), up ? spring : 0);
      if (k >= 1) poseCover(goal);
    });
  }

  /* ---------- Camera ---------- */
  let area = null, view = { eye: V(0, 8, 8), at: V(0, 0, 0), fov: 30 }, wide = true, looking = "";
  function aim(v) {
    camera.fov = v.fov; camera.position.copy(v.eye); camera.lookAt(v.at); camera.updateProjectionMatrix(); camera.updateMatrixWorld();
  }
  const headroom = () => Math.min(62, area.height * 0.17) / area.height; // room above the farthest cup for a name and a bid
  /** From your own seat: your cup, or the dice under it, at the bottom of the picture and the far players along the top. */
  function seatView(half, close) {
    const hi = 1 - 2 * headroom(), as = area.width / area.height, far = -(B - 0.95), near = close ? B - MINE + 0.47 * CUP + 0.2 : B - 0.12, dice = B - MINE;
    let h = close ? 1.9 : 6, back = close ? 2.4 : 2.6, v;
    for (let i = 0; i < 12; i++) {
      const z = dice + back, low = Math.atan2(h, z - near), top = Math.atan2(h - CUP_H * CUP, z - far);
      let a = top, b = low; // tilt so both fit exactly
      for (let j = 0; j < 30; j++) { const m = (a + b) / 2; if (Math.tan(m - top) / Math.tan(low - m) > hi / 0.98) b = m; else a = m; }
      const t = Math.tan(low - a) / 0.98;
      v = { eye: V(0, h, z), at: V(0, h - Math.sin(a) * 5, z - Math.cos(a) * 5), fov: (Math.atan(t) * 360) / Math.PI };
      const depth = Math.hypot(h, back) * Math.cos(Math.atan2(h, back) - a), over = half / (depth * t * as * 0.95);
      if (over <= 1.001) break;
      h *= over; back *= over;
    }
    return v;
  }
  /** Find the closest view from this angle that keeps every point inside the free area. */
  function frameOn(points, pitch, fov = 30) {
    const at = V(0, 0, 0), p = V(0, 0, 0), lo = -0.96, hi = 0.96; let far = 14, v;
    const pose = () => aim((v = { eye: V(at.x, Math.sin(pitch) * far, at.z + Math.cos(pitch) * far), at: at.clone(), fov }));
    const tan = Math.tan((fov * Math.PI) / 360), as = area.width / area.height;
    for (let i = 0; i < 24; i++) {
      pose();
      let l = 9, r = -9, b = 9, t = -9;
      for (const q of points) { const extra = q.label ? 2 * headroom() : 0; p.copy(q).applyMatrix4(camera.matrixWorldInverse); const x = p.x / (-p.z * tan * as), y = p.y / (-p.z * tan); l = Math.min(l, x); r = Math.max(r, x); b = Math.min(b, y); t = Math.max(t, y + extra); }
      at.z -= ((t + b - hi - lo) / 2) * far * tan / Math.sin(pitch) * 0.8; at.x += ((l + r) / 2) * far * tan * as * 0.8;
      far *= mix(1, Math.max((r - l) / 1.92, (t - b) / (hi - lo)), 0.8);
    }
    pose(); aim(view);
    return v;
  }
  let framing = { half: 1.2, points: [] };
  function lookAtTable(ms) {
    if (area) steer(looking === "count" ? frameOn(framing.points, wide ? 0.98 : 1.08) : seatView(framing.half, looking === "dice"), ms);
  }
  function steer(to, ms) {
    const from = { eye: view.eye.clone(), at: view.at.clone(), fov: view.fov };
    const go = (k) => { const e = inOut(k); view = { eye: from.eye.clone().lerp(to.eye, e), at: from.at.clone().lerp(to.at, e), fov: mix(from.fov, to.fov, e) }; aim(view); place(); };
    if (ms) move("camera", ms, 0, go); else { moves.delete("camera"); go(1); wake(); }
  }
  const screenAt = (v) => { const p = v.clone().project(camera); return { x: (p.x + 1) / 2 * innerWidth, y: (1 - p.y) / 2 * innerHeight }; };
  function place() {
    for (const s of seats) anchors.seats[s.id] = screenAt(s.crown);
    // The bid floats over the open velvet between you and the others.
    if (looking === "count") anchors.centre = screenAt(V(0, 0, 0.1));
    else { const a = screenAt(V(0, 0, -B + 1.7)), b = screenAt(looking === "dice" ? V(0, DIE, B - MINE - 0.5 * CUP) : V(0, CUP_H * CUP, B - MINE - 0.4 * CUP)); anchors.centre = { x: a.x, y: (a.y + b.y) / 2 }; }
    anchors.mine = mineAt.map((p) => ({ ...screenAt(p), size: Math.abs(screenAt(V(p.x + DIE * 0.6, p.y, p.z)).x - screenAt(V(p.x - DIE * 0.6, p.y, p.z)).x) }));
    const m = B - MINE, r = CUP * 0.56, top = screenAt(V(0, CUP_H * CUP, m - r * 0.7)).y, foot = screenAt(V(0, 0, m + r)).y;
    anchors.cup = { x: screenAt(V(0, 0, m)).x, top, foot, w: screenAt(V(r, 0, m)).x - screenAt(V(-r, 0, m)).x };
    onMove(anchors);
  }
  function resize() {
    const w = innerWidth, h = innerHeight;
    renderer.setPixelRatio(ratio); renderer.setSize(w, h, false);
    if (area) { camera.aspect = area.width / area.height; camera.setViewOffset(area.width, area.height, -area.left, -area.top, w, h); camera.updateProjectionMatrix(); }
    wake();
  }

  /* ---------- Following the game ---------- */
  /** Where everyone's dice slide for the count: a ring around the middle, close enough to read. */
  const crowded = { 4: [[-1.72, 0.1], [-1, -2.5], [1, -2.5], [1.72, 0.1]], 5: [[-1.72, 0.4], [-1.72, -1.95], [0, -3.7], [1.72, -1.95], [1.72, 0.4]] };
  function countAt(i, n) {
    if (!wide && crowded[n]) return V(crowded[n][i][0], 0, crowded[n][i][1]);
    const deg = 90 + (n > 1 ? { 2: 110, 3: 150, 4: 164, 5: 164 }[n] * (0.5 - i / (n - 1)) : 0), keep = N; N = 3;
    const [x, z] = edge(wide ? 3.2 : 1.72, wide ? 1.85 : 4 - 1.03 * CUP, // clear of the lifted cups
      (deg * Math.PI) / 180); N = keep;
    return V(x, 0, -z);
  }
  let mineAt = [], sig = "", dyes = {};
  const MINE = 1.12; // how far in from the edge your cup stands
  let owner = 0, before = {}; // what each player had, to notice a reroll
  const spreads = { 1: 0, 2: 62, 3: 100, 4: 122, 5: 138 };
  function seatAt(i, n) {
    const deg = 90 + (n > 1 ? spreads[n] / 2 - (spreads[n] * i) / (n - 1) : 0), t = (deg * Math.PI) / 180, [x, z] = edge(A, B, t);
    const l = Math.hypot(x, z);
    return (from) => V(x * (1 - from / l), 0, -z * (1 - from / l));
  }
  const api = {
    /** `o` holds: game view, my id, colours by id, which of my dice are picked, and what just happened. */
    show(o) {
      const { g, me, colors, picked, fx, look, most } = o, open = g.phase !== "bidding", first = hidden || sig !== "game";
      hidden = false; sig = "game";
      inkPips(g.wild || 0);
      dyes = colors; owner = me;
      CUP = 1.52 + Math.max(0, most - 5) * 0.075;
      const at = Math.max(g.players.findIndex((p) => p.id === me), 0), mine = g.players.find((p) => p.id === me);
      const others = [...g.players.slice(at), ...g.players.slice(0, at)].filter((p) => p.id !== me);
      if (first || fx.roll) { for (const k of [...moves.keys()]) if (k !== "camera") moves.delete(k); things.dice.clear(); }
      if (first) things.cups.clear();
      if (first || fx.roll) before = {};
      if (fx.roll) luck = Math.random();
      decks = []; seats = [];
      const keep = new Set(), cups = new Set(), still = first && !fx.roll, ms = still ? 0 : 1, turnAt = [];
      const bid = open ? g.outcome.bid : null, hit = (f) => f === bid.face || f === g.wild;
      const lit = (d, face, picked_) => (open ? light(d, hit(face) ? 1.12 : 0.34, hit(face) ? 1 : 0, still ? null : 1000) : light(d, 1, picked_ ? 1 : 0, null));

      const full = !wide && others.length > 3;
      others.forEach((p, i) => {
        const seat = seatAt(i, others.length), cup = seat(0.95), pile = countAt(i, others.length), side = V(-cup.z / B, 0, cup.x / A).normalize(), back = seat(full ? -2.4 : 0.85); // a full table on a phone has no room for them
        if (p.cards && !(open && full)) { const c = seat(0.95).addScaledVector(side, -1.5); decks.push({ x: c.x - 0.12, z: c.z, n: Math.min(p.cards, 5), yaw: jitter(String(p.id), 2) * 0.5 }); }
        seats.push({ id: p.id, crown: open ? pile.clone().setZ(pile.z - 0.47 * CUP).setY(DIE) : cup.clone().setY(CUP_H * CUP) });
        if (g.turn === p.id && !open) turnAt.push(cup);
        if (p.dice.length) {
          cups.add(p.id);
          const shown = p.dice.filter((d) => d.shown).length;
          if (ms && !open && (fx.roll || shown > (before[p.id] ?? shown))) shake(p.id, cup.x, cup.z, fx.roll ? i * 45 : 250);
          else if (open) sendCup(p.id, back.x, back.z, ms * 900, 260 + i * 60, 1.4);
          else sendCup(p.id, cup.x, cup.z, 0);
          before[p.id] = shown;
        }
        // Dice keep the scatter they fell in: under the cup, pushed into the open, and gathered for the count.
        const spot = scatter(`${p.id}/${luck}`, p.dice.length), mid = open ? pile : seat(2.35);
        p.dice.forEach((d, j) => {
          if (d.face == null) return;
          const key = `${p.id}:${j}`, s = spot[j], known = things.dice.has(key);
          keep.add(key);
          lit(sendDie(key, d.face, mid.x + s.x, mid.z + s.z, { yaw: s.yaw, spin: false, from: known || still ? null : V(cup.x + s.x, DIE / 2, cup.z + s.z), ms: ms * 640, delay: open ? 540 + i * 60 : fx.roll ? 900 : 300 }), d.face);
        });
      });

      // Your own dice stay under your cup until you lift it.
      mineAt = [];
      const mid = V(0, 0, B - MINE), pile = V(0, 0, wide ? 1.95 : 2.75), lifted = look && !open;
      if (!mine) cover.visible = false;
      if (mine) {
        const n = mine.dice.length, faces = mine.dice.map((d) => (d.shown ? "" : d.face)).join(), shown = mine.dice.filter((d) => d.shown).length;
        const rolled = fx.roll || (!open && before.me != null && before.me !== faces), spot = scatter(`${me}/${luck}/${open ? before.salt : (before.salt = rolled ? (before.salt || 0) + 1 : before.salt || 0)}`, n);
        const aside = V(wide ? -2.6 : -1.95, 0, B - (wide ? 1.3 : 2.1)), cup = things.cups.get(me), tipped = cup?.tip > 0, away = !tipped && cup?.p.distanceTo(mid) > 0.3, rattle = () => shake(me, mid.x, mid.z, 0);
        if (n) {
          cups.add(me);
          if (rolled && ms && tipped) tipCup(me, mid.x, mid.z, 0, 240, rattle);
          else if (rolled && ms && !away) rattle();
          else if (rolled && ms) sendCup(me, mid.x, mid.z, 420, 0, 1.2, rattle);
          else if (open) sendCup(me, aside.x, aside.z, ms * 700, 0, 1.25);
          else if (away || !cup) { sendCup(me, mid.x, mid.z, ms * 460, 0, 1.25); if (lifted) tipCup(me, mid.x, mid.z, TIP, 0); }
          else tipCup(me, mid.x, mid.z, lifted ? TIP : 0, ms * (lifted ? 420 : 260));
        }
        if (!open) before.me = faces;
        // Your top trick card doubles as the cover; without trick cards there is still one card to hide behind.
        const extra = clamp(g.cards.length - 1, 0, 4), lay = [wide ? 2.7 : 1.72, B - (wide ? 1.2 : 1.35), -0.2];
        if (extra) decks.push({ x: lay[0], z: lay[1], n: extra, yaw: lay[2] });
        if (n) sendCover(...lay, extra, mid, lifted, ms); else cover.visible = false;
        mine.dice.forEach((d, i) => {
          const s = spot[i], chosen = picked.has(i), key = `${me}:${i}`, c = open ? pile : mid;
          let x = c.x + s.x, z = c.z + s.z;
          if (d.shown && !open) { // out in the open, loosely beside the cup
            const k = mine.dice.slice(0, i).filter((q) => q.shown).length;
            x = -(0.56 * CUP + 0.32 + Math.floor(k / 4) * 0.52) + jitter(key + luck, 2) * 0.1; z = mid.z - 0.5 + (k % 4) * 0.46 + jitter(key + luck, 3) * 0.05;
          }
          mineAt.push(V(x, DIE / 2, z));
          if (d.face == null) return;
          keep.add(key);
          const wait = open ? 420 : fx.roll ? 800 : rolled && away ? 430 : rolled && tipped ? 240 : 0;
          lit(sendDie(key, d.face, x, z, { yaw: s.yaw, spin: false, lift: chosen ? 0.05 : 0, ms: ms * (open || (d.shown && !fx.roll) ? 640 : rolled ? 1 : 140), delay: wait }), d.face, chosen);
        });
        if (g.turn === me && !open) turnAt.push(null);
        framing.half = open ? 1 : Math.max(lifted ? 0.56 * CUP + (wide ? 0.42 : 0.54) : 0.56 * CUP + 0.25, shown ? 0.56 * CUP + 0.6 + (shown > 4 ? 0.52 : 0) : 0);
      }
      const r = 0.47 * CUP;
      framing.points = [...seats.map((s) => Object.assign(s.crown.clone(), { label: true })), ...seats.flatMap((s) => [V(s.crown.x - r - 0.08, 0, s.crown.z + 2 * r), V(s.crown.x + r + 0.08, 0, s.crown.z + 2 * r)]), V(0, 0, pile.z + r + 0.1)];
      for (const k of things.dice.keys()) if (!keep.has(k)) things.dice.delete(k);
      for (const k of things.cups.keys()) if (!cups.has(k)) things.cups.delete(k);

      turnRing.visible = !!turnAt[0];
      if (turnAt[0]) { const to = turnAt[0].clone().setY(0.012), from = turnRing.position.clone(); if (to.distanceTo(from) > 0.01) { if (ms) move("ring", 320, 0, (k) => turnRing.position.lerpVectors(from, to, ease(k))); else turnRing.position.copy(to); } }

      const mode = open ? "count" : lifted ? "dice" : "cup", key = `${mode}/${framing.half}/${CUP}`;
      if (first || framing.key !== key) { framing.key = key; looking = mode; lookAtTable(first ? 0 : open ? 900 : 520); } else place();
      wake();
    },
    /** The welcome picture: a spilled cup in the middle of the velvet. */
    hero() {
      hidden = false; sig = "hero"; looking = ""; moves.clear(); things.dice.clear(); things.cups.clear(); seats = []; mineAt = []; turnRing.visible = cover.visible = false; CUP = 1.45; dyes = { x: 0, y: 1, z: 3 };
      inkPips(1); buildTable(6.4, 4.5, 2.4);
      decks = [{ x: 1.55, z: -0.35, n: 3, yaw: 0.3 }];
      const c = sendCup("x", -1.3, -0.1, 0); c.p.y = 0.76; c.q.setFromEuler(new T.Euler(0.2, 0.5, Math.PI / 2 + 0.06));
      sendCup("y", -0.6, -2.05, 0); sendCup("z", 1.25, -2.1, 0);
      [[1, -0.3, 0.5], [5, 0.22, 0.2], [1, 0.52, 0.72], [3, 0.02, 0.95], [6, 0.86, 0.3]].forEach(([f, x, z], i) => sendDie("h" + i, f, x, z, { size: 1 }));
      if (area) steer(frameOn([V(-1.8, 0.9, 0), V(1.8, 0.9, 0), V(0, 1.75, -2), V(-1.3, 0, 1.3), V(1.3, 0, 1.3)], 0.5), 0);
      wake();
    },
    hide() { hidden = true; sig = ""; area = null; moves.clear(); },
    /** The part of the window the table should fill. */
    layout(rect, isWide) {
      if (rect.width < 10 || rect.height < 10) return;
      const same = area && ["left", "top", "width", "height"].every((k) => Math.abs(area[k] - rect[k]) < 1) && canvas._w === innerWidth && canvas._h === innerHeight;
      if (same) return;
      area = { left: rect.left, top: rect.top, width: rect.width, height: rect.height }; canvas._w = innerWidth; canvas._h = innerHeight; wide = isWide;
      const a = area.width / area.height;
      if (sig !== "hero") { const was = A; buildTable(...(a > 1.35 ? [6.4, 4.5, 2.4] : a > 0.95 ? [4.8, 4.5, 2.6] : [3.5, 4.9, 3])); if (was !== A) sig = ""; }
      resize();
      if (sig === "hero") api.hero(); else if (sig) lookAtTable(0);
      return sig === "";
    },
    /** Small pictures of the dice and players, so buttons and labels match the table. */
    pictures() {
      const out = { die: {}, cup: [] }, set = new T.Scene(), cam = new T.PerspectiveCamera(24, 1, 0.1, 30), size = renderer.getSize(new T.Vector2()), bg = renderer.getClearAlpha();
      set.environment = scene.environment; set.environmentIntensity = 0.75;
      const key = new T.DirectionalLight(0xffe2c0, 2.6); key.position.set(-2, 5, 3); set.add(key);
      renderer.setClearAlpha(0); renderer.setPixelRatio(1); renderer.shadowMap.needsUpdate = false;
      const snap = (px) => { renderer.setSize(px, px, false); renderer.render(set, cam); return canvas.toDataURL("image/png"); };
      const d = new T.Mesh(dieShape, bone); set.add(d);
      cam.position.set(0, 3.38 * DIE, 0.48 * DIE); cam.lookAt(0, 0, 0.02 * DIE);
      for (const red of [0, 7]) { inkPips(red); for (let f = 1; f <= 6; f++) { d.quaternion.copy(facing(f, 0)); out.die[f + (red ? "w" : "")] = snap(112); } }
      // The players are their cups.
      set.remove(d); cam.position.set(0, 1.9, 3.7); cam.lookAt(0, 0.6, 0);
      const c = new T.Mesh(cupShape, leather.clone()), band = new T.Mesh(bandShape, brass); set.add(c, band);
      for (const dye of DYES) { c.material.color.copy(dye); out.cup.push(snap(160)); }
      c.material.dispose();
      renderer.setClearAlpha(bg); renderer.setPixelRatio(ratio); renderer.setSize(size.x, size.y, false); redNow = null;
      return out;
    },
    stats: () => ({ scatter, sheet: () => sheet, cup: things.cups.get(owner), scale: CUP, middle: B - MINE, room: 0.47 * CUP, die: DIE, calls: renderer.info.render.calls, triangles: renderer.info.render.triangles, textures: renderer.info.memory.textures, ratio, moving: moves.size, drawing: !!frame }),
  };
  canvas.addEventListener("webglcontextrestored", wake);
  canvas.addEventListener("webglcontextlost", (e) => e.preventDefault());
  addEventListener("resize", () => { canvas._w = 0; });
  buildTable(6.4, 4.5, 2.4);
  return api;
};
