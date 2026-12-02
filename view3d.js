// Widok 3D budynku z pomiaru LiDAR (three.js r128): białe tło, pomarańczowe połacie, linie dachu, etykiety m².
(function (root) {
'use strict';
const LINE_COL = { okap: 0x1c64d1, kalenica: 0xd0201a, kosz: 0x6f2dbd, naroznik: 0xe8750a, krawedz_szczytowa: 0x23884a, krawedz_gorna: 0x0b7285, krawedz_plaska: 0x495057, zalamanie: 0x868e96 };
const FACE_COL = [0x8e9aa7, 0x84909d, 0x97a3af, 0x7d8996, 0x919daa, 0x8894a1, 0x9aa5b1, 0x808c99]; // połacie: neutralne szarości, linie wymiarowe dobrze widoczne
let three = null;
function loadThree() {
  if (three) return three;
  const load = src => new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('Nie udało się wczytać biblioteki 3D.')); document.head.appendChild(s); });
  three = load('https://cdnjs.cloudflare.com/ajax/libs/three.js/r128/three.min.js').then(() => load('https://cdn.jsdelivr.net/npm/three@0.128.0/examples/js/controls/OrbitControls.js'));
  return three;
}
// b: zapisany budynek {W,H,cells:[[r,c,label]], faces:[{pl:{a,b,c}, area}], lines:[...], groundZ}
const DIRS = ['Pn', 'Pn-Wsch', 'Wsch', 'Pd-Wsch', 'Pd', 'Pd-Zach', 'Zach', 'Pn-Zach'];
const dirOf = az => DIRS[Math.round(((az % 360) + 360) % 360 / 45) % 8];
const nf = (v, d = 1) => (+v).toLocaleString('pl-PL', { maximumFractionDigits: d });
// input: jeden budynek albo tablica budynków (widok działki). opts.parcel = [[E,N],...] w EPSG:2180
async function show(container, input, opts = {}) {
  await loadThree(); const T = window.THREE;
  const site = Array.isArray(input); const list = (site ? input : [input]).filter(Boolean);
  container.innerHTML = ''; container.style.position = 'relative';
  let w = container.clientWidth || 800, h = container.clientHeight || 500;
  const renderer = new T.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1)); renderer.setSize(w, h); renderer.setClearColor(0xe9eef3);
  container.appendChild(renderer.domElement);
  const scene = new T.Scene();
  scene.add(new T.HemisphereLight(0xffffff, 0xcfd3d6, 0.85));
  const sun = new T.DirectionalLight(0xffffff, 0.55); sun.position.set(-30, 60, 40); scene.add(sun);
  // wspólny układ: E -> x, wysokość -> y, N -> -z
  const wE = (b, x) => b.x0 + x + 0.5, wN = (b, y) => b.y1 + y - 0.5;
  const ext = [Infinity, Infinity, -Infinity, -Infinity];
  const addExt = (E, N) => { ext[0] = Math.min(ext[0], E); ext[1] = Math.min(ext[1], N); ext[2] = Math.max(ext[2], E); ext[3] = Math.max(ext[3], N); };
  list.forEach(b => { if (b.faces.length && b.faces[0].poly) b.faces.forEach(f => f.poly.forEach(p => addExt(wE(b, p[0]), wN(b, p[1]))));
    else b.cells.forEach(([r, c]) => addExt(b.x0 + c, b.y1 - r)); });
  if (site && opts.parcel) opts.parcel.forEach(([E, N]) => addExt(E, N));
  const CX = (ext[0] + ext[2]) / 2, CY = (ext[1] + ext[3]) / 2, G0 = Math.min(...list.map(b => b.groundZ));
  const pick = [], labels = [], flow = [];
  list.forEach((b, bi) => {
    const g0 = b.groundZ;
    const P = (lx, hh, lz) => [lx + b.x0 - CX, hh + g0 - G0, lz - b.y1 + CY];
    const set = new Set(b.cells.map(([r, c]) => r + ',' + c));
    const zf = (l, x, yN) => { const p = (b.faces[l] || b.faces[0]).pl; return p.a * x + p.b * yN + p.c - g0; };
    const pos = [], col = [], wpos = [];
    const polyMode = b.faces.length && b.faces[0].poly;
    if (polyMode) {
      const onOutline = (x, y) => (b.outline || []).some((A, k, O) => { const B = O[(k + 1) % O.length]; const dx = B[0] - A[0], dy = B[1] - A[1], L2 = dx * dx + dy * dy; const t = Math.max(0, Math.min(1, ((x - A[0]) * dx + (y - A[1]) * dy) / L2)); return Math.hypot(A[0] + t * dx - x, A[1] + t * dy - y) < 0.05; });
      b.faces.forEach((f, l) => {
        const V = f.poly.map(([x, y, z]) => P(x + 0.5, Math.max(0.1, z - g0), -y + 0.5));
        const fp = []; for (let k = 1; k < V.length - 1; k++) fp.push(...V[0], ...V[k], ...V[k + 1]);
        const gF = new T.BufferGeometry(); gF.setAttribute('position', new T.Float32BufferAttribute(fp, 3)); gF.computeVertexNormals();
        const base = FACE_COL[l % FACE_COL.length];
        const m = new T.Mesh(gF, new T.MeshLambertMaterial({ color: base, side: T.DoubleSide, flatShading: true }));
        m.userData = { b, f, i: l, bi, base }; scene.add(m); pick.push(m);
        if (!b.walls3d || !b.walls3d.length) f.poly.forEach((A, k) => { const B = f.poly[(k + 1) % f.poly.length];
          if (!onOutline(A[0], A[1]) || !onOutline(B[0], B[1])) return;
          const a1 = V[k], b1 = V[(k + 1) % V.length], a0 = [a1[0], g0 - G0, a1[2]], b0 = [b1[0], g0 - G0, b1[2]];
          wpos.push(...a0, ...b0, ...b1, ...a0, ...b1, ...a1); });
      });
    } else b.cells.forEach(([r, c, l]) => {
      const corners = [[c, r], [c + 1, r], [c + 1, r + 1], [c, r + 1]].map(([x, z]) => P(x, Math.max(0.1, zf(l, x - 0.5, -(z - 0.5))), z));
      const color = new T.Color(FACE_COL[l % FACE_COL.length]);
      [[0, 1, 2], [0, 2, 3]].forEach(t => t.forEach(k => { pos.push(...corners[k]); col.push(color.r, color.g, color.b); }));
      [[-1, 0, [c, r], [c + 1, r]], [1, 0, [c + 1, r + 1], [c, r + 1]], [0, -1, [c, r + 1], [c, r]], [0, 1, [c + 1, r], [c + 1, r + 1]]].forEach(([dr, dc, A, B]) => {
        if (set.has((r + dr) + ',' + (c + dc))) return;
        const ha = Math.max(0.1, zf(l, A[0] - 0.5, -(A[1] - 0.5))), hb = Math.max(0.1, zf(l, B[0] - 0.5, -(B[1] - 0.5)));
        const a0 = P(A[0], 0, A[1]), b0 = P(B[0], 0, B[1]), a1 = P(A[0], ha, A[1]), b1 = P(B[0], hb, B[1]);
        wpos.push(...a0, ...b0, ...b1, ...a0, ...b1, ...a1); });
    });
    if (b.walls3d && b.walls3d.length) b.walls3d.forEach(W => { const V = W.map(([x, y, z]) => P(x + 0.5, Math.max(0, z - g0), -y + 0.5)); for (let k = 1; k < V.length - 1; k++) wpos.push(...V[0], ...V[k], ...V[k + 1]); });
    if (pos.length) { const roofG = new T.BufferGeometry(); roofG.setAttribute('position', new T.Float32BufferAttribute(pos, 3)); roofG.setAttribute('color', new T.Float32BufferAttribute(col, 3)); roofG.computeVertexNormals();
      scene.add(new T.Mesh(roofG, new T.MeshLambertMaterial({ vertexColors: true, side: T.DoubleSide, flatShading: true }))); }
    const wallG = new T.BufferGeometry(); wallG.setAttribute('position', new T.Float32BufferAttribute(wpos, 3)); wallG.computeVertexNormals();
    scene.add(new T.Mesh(wallG, new T.MeshLambertMaterial({ color: 0xfbfbfa, side: T.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 })));
    if (wpos.length) scene.add(new T.LineSegments(new T.EdgesGeometry(wallG, 25), new T.LineBasicMaterial({ color: 0x8b949e })));
    (b.lines || []).forEach(L => {
      const p0 = P(L.p0[0] + 0.5, Math.max(0.1, L.z0 - g0) + 0.06, -L.p0[1] + 0.5), p1 = P(L.p1[0] + 0.5, Math.max(0.1, L.z1 - g0) + 0.06, -L.p1[1] + 0.5);
      scene.add(new T.Mesh(new T.TubeGeometry(new T.LineCurve3(new T.Vector3(...p0), new T.Vector3(...p1)), 1, 0.075, 6, false), new T.MeshBasicMaterial({ color: LINE_COL[L.type] ?? 0x333333 })));
    });
    const gut = gutters(b);
    gut.runs.forEach(R => R.segs.forEach(L => {
      const p0 = P(L.p0[0] + 0.5, Math.max(0.1, L.z0 - g0) - 0.15, -L.p0[1] + 0.5), p1 = P(L.p1[0] + 0.5, Math.max(0.1, L.z1 - g0) - 0.15, -L.p1[1] + 0.5);
      scene.add(new T.Mesh(new T.TubeGeometry(new T.LineCurve3(new T.Vector3(...p0), new T.Vector3(...p1)), 1, 0.08, 8, false), new T.MeshLambertMaterial({ color: 0x343a40 })));
    }));
    gut.pipes.forEach(p => { const top = P(p[0] + 0.5, Math.max(0.1, p[2] - g0) - 0.15, -p[1] + 0.5), bot = g0 - G0, len = Math.max(0.1, top[1] - bot);
      const m = new T.Mesh(new T.CylinderGeometry(0.06, 0.06, len, 8), new T.MeshLambertMaterial({ color: 0x343a40 })); m.position.set(top[0], bot + len / 2, top[2]); scene.add(m); });
    b.faces.forEach(f => { if (!f.poly || f.flat || f.area < 3) return;
      let nx = 0, ny = 0, nz = 0; const Q = f.poly; for (let i = 0; i < Q.length; i++) { const a = Q[i], c = Q[(i + 1) % Q.length]; nx += a[1] * c[2] - a[2] * c[1]; ny += a[2] * c[0] - a[0] * c[2]; nz += a[0] * c[1] - a[1] * c[0]; }
      if (nz < 0) { nx = -nx; ny = -ny; nz = -nz; } const hl = Math.hypot(nx, ny); if (hl < 1e-6) return;
      const dir = new T.Vector3(nx / hl, -hl / nz, -ny / hl).normalize();             // w dół połaci (scena)
      const nrm = new T.Vector3(nx, nz, -ny).normalize(); const side = new T.Vector3().crossVectors(dir, nrm).normalize();
      // długość proporcjonalna do połaci (rzut wzdłuż spadku), cienka linia + smukły grot, leży na połaci
      const pts = f.poly.map(([x, y, z]) => new T.Vector3(...P(x + 0.5, Math.max(0.1, z - g0), -y + 0.5)));
      const c0 = new T.Vector3(...P(f.cx + 0.5, Math.max(0.1, f.zc - g0), -f.cy + 0.5));
      const ext = pts.map(p => p.clone().sub(c0).dot(dir)); const along = Math.max(...ext) - Math.min(...ext);
      const L = Math.min(3.2, Math.max(0.9, along * 0.45)), wS = 0.035, wH = Math.min(0.22, L * 0.12), hH = Math.min(0.55, L * 0.28);
      const o = c0.clone().addScaledVector(nrm, 0.04).addScaledVector(dir, -L / 2);
      const at = (u, v) => o.clone().addScaledVector(dir, u).addScaledVector(side, v);
      const A = [at(0, -wS), at(L - hH, -wS), at(L - hH, wS), at(0, wS), at(L - hH, -wH), at(L, 0), at(L - hH, wH)];
      const gA = new T.BufferGeometry().setFromPoints([A[0], A[1], A[2], A[0], A[2], A[3], A[4], A[5], A[6]]);
      const arr = new T.Mesh(gA, new T.MeshBasicMaterial({ color: 0x1c64d1, side: T.DoubleSide, transparent: true, opacity: 0.85, depthWrite: false })); scene.add(arr); flow.push(arr); });
    (b.chimneys || []).forEach(c => { const base = Math.max(0.1, c.z0 - g0);
      const m = new T.Mesh(new T.BoxGeometry(Math.max(0.4, c.w), c.h + 0.2, Math.max(0.4, c.d)), new T.MeshLambertMaterial({ color: 0x4b4b4b }));
      m.position.set(...P(c.x + 0.5, base + (c.h + 0.2) / 2 - 0.1, -c.y + 0.5)); scene.add(m); });
    b.faces.forEach(f => { const d = document.createElement('div'); d.className = 'lbl3d'; d.textContent = nf(f.area) + ' m²'; container.appendChild(d);
      labels.push({ d, v: new T.Vector3(...P(f.cx + 0.5, Math.max(0.1, f.zc - g0) + 0.3, -f.cy + 0.5)), small: site || f.area < 6 }); });
    if (site) { const top = Math.max(...b.faces.map(f => f.poly ? Math.max(...f.poly.map(p => p[2])) : f.zc)); const fx = b.faces.reduce((s, f) => s + f.cx * f.area, 0) / b.faces.reduce((s, f) => s + f.area, 0), fy = b.faces.reduce((s, f) => s + f.cy * f.area, 0) / b.faces.reduce((s, f) => s + f.area, 0);
      const d = document.createElement('div'); d.className = 'lbl3d bn'; d.textContent = b.name.replace(/\s*\(.*\)$/, '') + ': ' + (b.prec ? 'ok. ' : '') + nf(b.totals.roofArea, 0) + ' m²'; container.appendChild(d);
      labels.push({ d, v: new T.Vector3(...P(fx + 0.5, top - g0 + 1.6, -fy + 0.5)), small: false }); }
    (b.lines || []).forEach(L => { if (L.type === 'zalamanie' || L.len < 1.5) return;
      const d = document.createElement('div'); d.className = 'lbl3d ln'; d.style.borderLeft = '4px solid #' + (LINE_COL[L.type] || 0x333333).toString(16).padStart(6, '0'); d.textContent = nf(L.len, 2) + ' m'; container.appendChild(d);
      labels.push({ d, v: new T.Vector3(...P((L.p0[0] + L.p1[0]) / 2 + 0.5, Math.max(0.1, (L.z0 + L.z1) / 2 - g0) + 0.15, -(L.p0[1] + L.p1[1]) / 2 + 0.5)), small: false }); });
  });
  if (site) container.classList.add('noln');
  // teren: trawa + działka
  const spanX = ext[2] - ext[0], spanY = ext[3] - ext[1], span = Math.max(spanX, spanY, 8);
  const pspan = opts.parcel ? Math.max(...opts.parcel.map(([E, N]) => Math.max(Math.abs(E - CX), Math.abs(N - CY)))) * 2 : 0;
  const ground = new T.Mesh(new T.PlaneGeometry(Math.max(span * 6, pspan * 1.5) + 60, Math.max(span * 6, pspan * 1.5) + 60), new T.MeshLambertMaterial({ color: 0x5f8f45 })); ground.rotation.x = -Math.PI / 2; ground.position.y = -0.03; scene.add(ground);
  if (opts.parcel && opts.parcel.length > 2) {
    const sh = new T.Shape(opts.parcel.map(([E, N]) => new T.Vector2(E - CX, N - CY)));
    const pm = new T.Mesh(new T.ShapeGeometry(sh), new T.MeshLambertMaterial({ color: 0x74a556, side: T.DoubleSide })); pm.rotation.x = -Math.PI / 2; pm.position.y = -0.015; scene.add(pm);
    opts.parcel.forEach(([E, N], k, A) => { const [E2, N2] = A[(k + 1) % A.length];
      scene.add(new T.Mesh(new T.TubeGeometry(new T.LineCurve3(new T.Vector3(E - CX, 0.02, CY - N), new T.Vector3(E2 - CX, 0.02, CY - N2)), 1, 0.07, 6, false), new T.MeshBasicMaterial({ color: 0xffffff }))); });
  }
  // kamera
  const camera = new T.PerspectiveCamera(40, w / h, 0.5, 3000);
  const bspan = site ? Math.max(8, ...list.map(b => { const E = b.faces.flatMap(f => (f.poly || []).map(p => wE(b, p[0]))), N = b.faces.flatMap(f => (f.poly || []).map(p => wN(b, p[1]))); return E.length ? Math.max(Math.max(...E) - Math.min(...E), Math.max(...N) - Math.min(...N)) * 1.6 : 8; }), Math.min(span, 45)) : span;
  camera.position.set(-bspan * 0.75, bspan * 0.8, bspan * 1.05);
  const controls = new T.OrbitControls(camera, renderer.domElement); controls.target.set(0, 2, 0); controls.maxPolarAngle = Math.PI / 2.05; controls.update();
  // podpowiedź i karta połaci
  const tip = document.createElement('div'); tip.className = 'tip3d'; tip.hidden = true; container.appendChild(tip);
  const card = document.createElement('div'); card.className = 'card3d'; card.hidden = true; container.appendChild(card);
  const faceTxt = u => `${u.f.flat ? 'płaska' : nf(u.f.pitch, 0) + '° · ' + dirOf(u.f.az)} · <b>${nf(u.f.area)} m²</b>`;
  let hov = null, sel = null;
  const paint = () => pick.forEach(m => { const u = m.userData;
    m.material.color.setHex(m === sel ? 0xe2231a : m === hov ? 0xf08a84 : (hov && site && hov.userData.b === u.b) || (sel && site && sel.userData.b === u.b) ? 0xf6cfcc : u.base);
    });
  const ray = new T.Raycaster(), mv = new T.Vector2();
  const hitAt = ev => { const r = renderer.domElement.getBoundingClientRect(); mv.set((ev.clientX - r.left) / r.width * 2 - 1, -(ev.clientY - r.top) / r.height * 2 + 1); ray.setFromCamera(mv, camera); const x = ray.intersectObjects(pick)[0]; return x ? x.object : null; };
  const showCard = () => { if (!sel) { card.hidden = true; return; } const u = sel.userData, B = u.b;
    card.innerHTML = `<button class="x3d" aria-label="Zamknij">×</button><b>${B.name}</b> — dach ${B.prec ? 'ok. ' : ''}${nf(B.totals.roofArea)} m²<br>Połać ${u.i + 1}: ${faceTxt(u)}<span class="mut"> · rzut ${nf(u.f.ground || u.f.area * Math.cos(u.f.pitch * Math.PI / 180))} m²</span>` +
      (site ? '' : '') + `<br><span class="mut">okap ok. ${nf(B.totals.hEave)} m · kalenica ok. ${nf(B.totals.hRidge)} m nad terenem</span>`;
    card.hidden = false; card.querySelector('.x3d').onclick = e => { e.stopPropagation(); sel = null; paint(); showCard(); draw(); }; };
  let down = null;
  renderer.domElement.addEventListener('pointerdown', e => { down = [e.clientX, e.clientY]; });
  renderer.domElement.addEventListener('pointerup', e => { if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 6) return; const m = hitAt(e); sel = m === sel ? null : m; if (e.pointerType !== 'mouse') hov = null; paint(); showCard(); tip.hidden = true; draw(); });
  renderer.domElement.addEventListener('pointermove', e => { if (e.pointerType !== 'mouse' || e.buttons) return; const m = hitAt(e);
    if (m !== hov) { hov = m; paint(); draw(); }
    renderer.domElement.style.cursor = m ? 'pointer' : 'grab';
    if (m) { const r = container.getBoundingClientRect(); tip.innerHTML = (site ? '<b>' + m.userData.b.name + '</b><br>' : '') + 'Połać ' + (m.userData.i + 1) + ': ' + faceTxt(m.userData); tip.style.left = (e.clientX - r.left + 14) + 'px'; tip.style.top = (e.clientY - r.top + 14) + 'px'; tip.hidden = false; } else tip.hidden = true; });
  renderer.domElement.addEventListener('pointerleave', () => { tip.hidden = true; if (hov) { hov = null; paint(); draw(); } });
  const draw = () => {
    renderer.render(scene, camera);
    labels.forEach(L => { const p = L.v.clone().project(camera); L.d.style.display = (p.z > 1 || L.small) ? 'none' : ''; L.d.style.left = ((p.x + 1) / 2 * w) + 'px'; L.d.style.top = ((1 - p.y) / 2 * h) + 'px'; });
  };
  controls.addEventListener('change', draw); draw();
  const ro = new ResizeObserver(() => { const W2 = container.clientWidth, H2 = container.clientHeight; if (!W2 || !H2) return; w = W2; h = H2; renderer.setSize(W2, H2); camera.aspect = W2 / H2; camera.updateProjectionMatrix(); draw(); });
  ro.observe(container);
  return {
    snapshot(q = 0.82) { const s = sel, hv = hov; sel = hov = null; paint(); draw(); const u = renderer.domElement.toDataURL('image/jpeg', q); sel = s; hov = hv; paint(); draw(); return u; },
    dispose() { ro.disconnect(); renderer.dispose(); container.innerHTML = ''; container.classList.remove('noln'); }
  };
}
// rynny z okapów: łączenie odcinków w ciągi, narożniki, zakończenia, rury spustowe (1 na ok. 10 m)
function gutters(b) {
  const segs = (b.lines || []).filter(l => l.type === 'okap' && l.len >= 0.8);
  const E = []; segs.forEach((s, i) => { E.push({ i, p: s.p0, z: s.z0 }); E.push({ i, p: s.p1, z: s.z1 }); });
  const near = (a, c) => Math.hypot(a.p[0] - c.p[0], a.p[1] - c.p[1]) < 1.2;
  // unia odcinków połączonych końcami
  const par = segs.map((_, i) => i), f = i => (par[i] === i ? i : (par[i] = f(par[i])));
  const joins = new Map();
  for (let x = 0; x < E.length; x++) for (let y = x + 1; y < E.length; y++) if (E[x].i !== E[y].i && near(E[x], E[y])) { par[f(E[x].i)] = f(E[y].i); joins.set(x, true); joins.set(y, true); }
  const groups = {}; segs.forEach((s, i) => { (groups[f(i)] = groups[f(i)] || []).push(i); });
  const runs = Object.values(groups).map(ix => {
    const R = { segs: ix.map(i => segs[i]), len: ix.reduce((s, i) => s + segs[i].len, 0) };
    const myE = E.map((e, k) => ({ e, k })).filter(o => ix.includes(o.e.i));
    const free = myE.filter(o => !joins.get(o.k)).map(o => o.e);
    R.endsN = free.length; R.corners = Math.round((myE.length - free.length) / 2); R.closed = free.length === 0;
    R.pipes = Math.max(R.closed ? 2 : 1, Math.ceil(R.len / 10)); R.free = free.length ? free : myE.map(o => o.e); return R; });
  const pipes = []; runs.forEach(R => { for (let k = 0; k < R.pipes; k++) { const e = R.free[Math.floor(k * R.free.length / R.pipes)]; if (e) pipes.push([e.p[0], e.p[1], e.z]); } });
  const hE = (b.totals && b.totals.hEave) || 3, len = runs.reduce((s, R) => s + R.len, 0);
  return { runs, pipes, length: len, corners: runs.reduce((s, R) => s + R.corners, 0), endsN: runs.reduce((s, R) => s + R.endsN, 0),
    pipesN: pipes.length, pipeLen: pipes.length * (hE + 0.3), hooks: Math.ceil(len / 0.6) };
}
root.View3D = { show, loadThree, LINE_COL, gutters };
})(window);
