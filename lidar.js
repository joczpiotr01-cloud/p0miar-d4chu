// Analiza dachu z numerycznego modelu pokrycia terenu (NMPT, siatka 1 m).
// Wejście: siatka wysokości Z (W x H, wiersz 0 = północ), opcjonalnie teren G, komórka kliknięcia.
// Wyjście: połacie (kąt, kierunek, powierzchnia), linie (okapy, kalenice, kosze, narożniki, krawędzie szczytowe),
// elewacje (ściany wg stron świata), dane do widoku 3D.
(function (root) {
'use strict';
const DEG = 180 / Math.PI;

function solve3(m, v) {
  const [a, b, c, d, e, f, g, h, i] = m;
  const det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
  if (Math.abs(det) < 1e-9) return null;
  const inv = [e * i - f * h, c * h - b * i, b * f - c * e, f * g - d * i, a * i - c * g, c * d - a * f, d * h - e * g, b * g - a * h, a * e - b * d];
  return [0, 1, 2].map(r => (inv[r * 3] * v[0] + inv[r * 3 + 1] * v[1] + inv[r * 3 + 2] * v[2]) / det);
}
// dopasowanie płaszczyzny z = a*x + b*y + c (punkty [x,y,z])
function fitPlane(P) {
  const n = P.length; if (n < 3) return null;
  let mx = 0, my = 0, mz = 0; for (const p of P) { mx += p[0]; my += p[1]; mz += p[2]; } mx /= n; my /= n; mz /= n;
  let sxx = 0, syy = 0, sxy = 0, sxz = 0, syz = 0;
  for (const p of P) { const x = p[0] - mx, y = p[1] - my, z = p[2] - mz; sxx += x * x; syy += y * y; sxy += x * y; sxz += x * z; syz += y * z; }
  const s = solve3([sxx, sxy, 0, sxy, syy, 0, 0, 0, n], [sxz, syz, 0]); if (!s) return null;
  const a = s[0], b = s[1], c = mz - a * mx - b * my;
  let r = 0; for (const p of P) { const d = p[2] - (a * p[0] + b * p[1] + c); r += d * d; }
  return { a, b, c, rms: Math.sqrt(r / n) };
}
const normal = pl => { const l = Math.hypot(pl.a, pl.b, 1); return [-pl.a / l, -pl.b / l, 1 / l]; };
const angBetween = (n1, n2) => Math.acos(Math.max(-1, Math.min(1, n1[0] * n2[0] + n1[1] * n2[1] + n1[2] * n2[2]))) * DEG;
const pitchOf = pl => Math.atan(Math.hypot(pl.a, pl.b)) * DEG;
// kierunek spadku (azymut od północy, zgodnie z zegarem); x = wschód, y = północ
const azOf = pl => ((Math.atan2(-pl.a, -pl.b) * DEG) + 360) % 360;
const percentile = (arr, q) => { const s = arr.filter(Number.isFinite).sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * q))] : 0; };

// rozbija punkty na odcinki: mierzy rozpiętość wzdłuż dirM, dzieli przy przerwach > gap wzdłuż dirS
function segments(pts, dirM, dirS, gap) {
  if (!pts.length) return [];
  const arr = pts.map(p => ({ m: p[0] * dirM[0] + p[1] * dirM[1], s: p[0] * dirS[0] + p[1] * dirS[1], p })).sort((a, b) => a.s - b.s);
  const groups = []; let cur = [arr[0]];
  for (let i = 1; i < arr.length; i++) { if (arr[i].s - arr[i - 1].s > gap) { groups.push(cur); cur = []; } cur.push(arr[i]); }
  groups.push(cur);
  return groups.map(g => {
    // dalsze dzielenie wzdłuż dirM przy przerwach
    g.sort((a, b) => a.m - b.m); const out = []; let c = [g[0]];
    for (let i = 1; i < g.length; i++) { if (g[i].m - g[i - 1].m > gap) { out.push(c); c = []; } c.push(g[i]); }
    out.push(c); return out;
  }).flat().filter(g => g.length >= 2).map(g => {
    const ms = g.map(o => o.m), ss = g.map(o => o.s);
    const m0 = Math.min(...ms), m1 = Math.max(...ms), sm = ss.reduce((a, b) => a + b, 0) / ss.length;
    return { len: m1 - m0 + 1, m0: m0 - 0.5, m1: m1 + 0.5, s: sm, n: g.length };
  });
}

function analyze(o) {
  const { Z, W, H } = o; const N = W * H;
  const minH = o.minHeight || 2.2;
  const G = o.G || null; const g0 = G ? 0 : percentile(Array.from(Z), 0.12);
  const ground = i => (G && Number.isFinite(G[i]) ? G[i] : g0);
  const Hn = new Float32Array(N); for (let i = 0; i < N; i++) Hn[i] = Number.isFinite(Z[i]) ? Z[i] - ground(i) : -99;
  const X = i => i % W, Y = i => -Math.floor(i / W); // lokalne: x na wschód, y na północ (m)
  const idx = (r, c) => (r < 0 || c < 0 || r >= H || c >= W) ? -1 : r * W + c;
  const N4 = [[-1, 0], [1, 0], [0, -1], [0, 1]];
  // lokalne płaszczyzny 3x3
  const la = new Float32Array(N), lb = new Float32Array(N), lr = new Float32Array(N).fill(9);
  for (let r = 0; r < H; r++) for (let c = 0; c < W; c++) {
    const i = r * W + c; if (Hn[i] < minH) continue; const P = [];
    for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) { const j = idx(r + dr, c + dc); if (j >= 0 && Hn[j] >= minH) P.push([X(j), Y(j), Z[j]]); }
    const pl = P.length >= 6 ? fitPlane(P) : null; if (pl) { la[i] = pl.a; lb[i] = pl.b; lr[i] = pl.rms; }
  }
  const inB = new Uint8Array(N); const comp = []; let start = -1;
  const smooth = i => Hn[i] >= minH && lr[i] < 0.45;
  if (o.footprint && o.footprint.length >= 3) {
    // maska z obrysu budynku (ewidencja) + okap do 1,2 m poza ścianą
    const fp = o.footprint, inP = p => { let c = false; for (let i = 0, j = fp.length - 1; i < fp.length; j = i++) { const A = fp[i], B = fp[j]; if (((A[1] > p[1]) !== (B[1] > p[1])) && (p[0] < (B[0] - A[0]) * (p[1] - A[1]) / (B[1] - A[1]) + A[0])) c = !c; } return c; };
    const dP = p => { let d = Infinity; for (let i = 0; i < fp.length; i++) { const A = fp[i], B = fp[(i + 1) % fp.length]; const dx = B[0] - A[0], dy = B[1] - A[1], L2 = dx * dx + dy * dy || 1; const t = Math.max(0, Math.min(1, ((p[0] - A[0]) * dx + (p[1] - A[1]) * dy) / L2)); d = Math.min(d, Math.hypot(A[0] + t * dx - p[0], A[1] + t * dy - p[1])); } return d; };
    for (let i = 0; i < N; i++) { const p = [X(i), Y(i)]; const inside = inP(p); if ((inside && Hn[i] >= 1.2) || (!inside && dP(p) <= 1.2 && Hn[i] >= minH)) { inB[i] = 1; comp.push(i); } }
    if (comp.length < 10) return { error: 'Budynek z ewidencji nie ma dachu w danych wysokościowych (może być nowszy niż nalot LiDAR). Obrysuj dach ręcznie.' };
    start = comp[0];
  } else {
  // start: komórka kliknięcia lub najbliższa „gładka” wysoka komórka
  start = -1; { const r0 = o.cr, c0 = o.cc; let best = 1e9;
    for (let dr = -8; dr <= 8; dr++) for (let dc = -8; dc <= 8; dc++) { const j = idx(r0 + dr, c0 + dc); if (j >= 0 && smooth(j)) { const d = dr * dr + dc * dc; if (d < best) { best = d; start = j; } } } }
  if (start < 0) return { error: 'Nie znaleziono budynku pod celownikiem (brak dachu w danych wysokościowych). Ustaw celownik na środku dachu albo budynek może być nowszy niż dane.' };
  // spójny obszar dachu
  comp.push(start); inB[start] = 1;
  for (let k = 0; k < comp.length && comp.length < 4000; k++) {
    const i = comp[k], r = Math.floor(i / W), c = i % W;
    for (const [dr, dc] of N4) { const j = idx(r + dr, c + dc); if (j >= 0 && !inB[j] && smooth(j)) { inB[j] = 1; comp.push(j); } }
  }
  if (comp.length >= 4000) return { error: 'Obszar jest zbyt duży (prawdopodobnie zabudowa zwarta lub las). Spróbuj obrysu ręcznego.' };
  // dołącz komórki krawędziowe (kalenice, okapy), które odrzuciła szorstkość
  const add = [];
  for (const i of comp) { const r = Math.floor(i / W), c = i % W; for (const [dr, dc] of N4) { const j = idx(r + dr, c + dc); if (j >= 0 && !inB[j] && Hn[j] >= minH) { inB[j] = 2; add.push(j); } } }
  add.forEach(j => { inB[j] = 1; comp.push(j); });
  // wypełnij dziury (kominy, okna)
  { const out = new Uint8Array(N), q = [];
    for (let r = 0; r < H; r++) for (let c = 0; c < W; c++) if ((r === 0 || c === 0 || r === H - 1 || c === W - 1) && !inB[r * W + c]) { out[r * W + c] = 1; q.push(r * W + c); }
    for (let k = 0; k < q.length; k++) { const i = q[k], r = Math.floor(i / W), c = i % W; for (const [dr, dc] of N4) { const j = idx(r + dr, c + dc); if (j >= 0 && !inB[j] && !out[j]) { out[j] = 1; q.push(j); } } }
    for (let i = 0; i < N; i++) if (!inB[i] && !out[i] && Number.isFinite(Z[i])) { inB[i] = 1; comp.push(i); } }

  // ---- otwarcie morfologiczne: usuń wąskie „ogony” (gałęzie, płoty, sąsiednie wiaty) ----
  {
    const er = comp.filter(i => { const r = Math.floor(i / W), c = i % W; return N4.every(([dr, dc]) => { const j = idx(r + dr, c + dc); return j >= 0 && inB[j]; }); });
    if (er.length >= 20) {
      const E = new Uint8Array(N); er.forEach(i => { E[i] = 1; });
      let s0 = er[0], bd = 1e9; const sr = Math.floor(start / W), sc = start % W;
      er.forEach(i => { const d = (Math.floor(i / W) - sr) ** 2 + (i % W - sc) ** 2; if (d < bd) { bd = d; s0 = i; } });
      const keep = new Uint8Array(N), q = [s0]; keep[s0] = 1;
      for (let k = 0; k < q.length; k++) { const i = q[k], r = Math.floor(i / W), c = i % W; for (const [dr, dc] of N4) { const j = idx(r + dr, c + dc); if (j >= 0 && E[j] && !keep[j]) { keep[j] = 1; q.push(j); } } }
      const nb = new Uint8Array(N); // dylatacja z powrotem (tylko w obrębie pierwotnego obszaru)
      for (const i of comp) { if (keep[i]) { nb[i] = 1; continue; } const r = Math.floor(i / W), c = i % W; if ([[-1,-1],[-1,0],[-1,1],[0,-1],[0,1],[1,-1],[1,0],[1,1]].some(([dr, dc]) => { const j = idx(r + dr, c + dc); return j >= 0 && keep[j]; })) nb[i] = 1; }
      const nc = comp.filter(i => nb[i]);
      if (nc.length >= comp.length * 0.5) { inB.fill(0); nc.forEach(i => { inB[i] = 1; }); comp.length = 0; nc.forEach(i => comp.push(i)); }
    }
  }
  }
  // ---- najpierw: dopasowanie typowego kształtu dachu do prostokątnego budynku ----
  if (!o.noPrimitive) {
    const prim = fitPrimitive(comp, X, Y, Z, Hn, ground, o.footprint);
    if (prim) { prim.grid = { W, H, lab: new Int32Array(N).fill(0), inB, Z, Hn, ground: g0 }; prim.comp = comp; return prim; }
  }
  // ---- segmentacja na połacie (rozrost obszarów) ----
  const lab = new Int32Array(N).fill(-1); let regs = [];
  const pts = cells => cells.map(i => [X(i), Y(i), Z[i]]);
  const order = comp.filter(i => lr[i] < 0.2).sort((p, q) => lr[p] - lr[q]);
  for (const s of order) {
    if (lab[s] !== -1) continue;
    const id = regs.length; let pl = { a: la[s], b: lb[s], c: Z[s] - la[s] * X(s) - lb[s] * Y(s) }; let nrm = normal(pl);
    const cells = [s]; lab[s] = id; let lastFit = 1;
    for (let k = 0; k < cells.length; k++) {
      const i = cells[k], r = Math.floor(i / W), c = i % W;
      for (const [dr, dc] of N4) {
        const j = idx(r + dr, c + dc); if (j < 0 || !inB[j] || lab[j] !== -1) continue;
        const dz = Math.abs(Z[j] - (pl.a * X(j) + pl.b * Y(j) + pl.c));
        const ok = lr[j] < 0.45 ? (angBetween(nrm, normal({ a: la[j], b: lb[j] })) < 14 && dz < 0.35) : dz < 0.2;
        if (ok) { lab[j] = id; cells.push(j); }
      }
      if (cells.length >= lastFit * 1.6 && cells.length >= 6) { const f = fitPlane(pts(cells)); if (f) { pl = f; nrm = normal(pl); } lastFit = cells.length; }
    }
    if (cells.length < 6) { cells.forEach(i => { lab[i] = -2; }); continue; }
    regs.push({ id, cells, pl });
  }
  for (const i of comp) if (lab[i] === -2) lab[i] = -1;
  // przypisz pozostałe komórki do sąsiedniej płaszczyzny
  for (let pass = 0; pass < 6; pass++) {
    let ch = 0;
    for (const i of comp) {
      if (lab[i] !== -1) continue; const r = Math.floor(i / W), c = i % W; let best = -1, bd = 0.8;
      for (const [dr, dc] of N4) { const j = idx(r + dr, c + dc); if (j < 0 || lab[j] < 0) continue; const R = regs[lab[j]]; const d = Math.abs(Z[i] - (R.pl.a * X(i) + R.pl.b * Y(i) + R.pl.c)); if (d < bd) { bd = d; best = lab[j]; } }
      if (best >= 0 || pass === 5) { if (best < 0) { for (const [dr, dc] of N4) { const j = idx(r + dr, c + dc); if (j >= 0 && lab[j] >= 0) { best = lab[j]; break; } } } if (best >= 0) { lab[i] = best; regs[best].cells.push(i); ch++; } }
    }
    if (!ch && pass < 5) continue;
  }
  const refit = () => { regs.forEach(R => { R.cells = comp.filter(i => lab[i] === R.id); const f = fitPlane(pts(R.cells)); if (f) R.pl = f; }); regs = regs.filter(R => R.cells.length); };
  refit();
  // scal podobne sąsiednie połacie
  const adjPairs = () => { const m = new Map(); for (const i of comp) { const r = Math.floor(i / W), c = i % W; for (const [dr, dc] of [[1, 0], [0, 1]]) { const j = idx(r + dr, c + dc); if (j < 0 || lab[j] < 0 || lab[i] < 0 || lab[j] === lab[i]) continue; const a = Math.min(lab[i], lab[j]), b = Math.max(lab[i], lab[j]); const k = a + ':' + b; if (!m.has(k)) m.set(k, []); m.get(k).push([i, j]); } } return m; };
  for (let it = 0; it < 20; it++) {
    const byId = new Map(regs.map(R => [R.id, R])); let merged = false;
    for (const [k, prs] of adjPairs()) {
      const [a, b] = k.split(':').map(Number), A = byId.get(a), B = byId.get(b); if (!A || !B) continue;
      const small = Math.min(A.cells.length, B.cells.length);
      const ang = angBetween(normal(A.pl), normal(B.pl));
      const both = fitPlane(pts(A.cells.concat(B.cells)));
      if ((ang < 9 && both && both.rms < 0.25) || (small < 8 && prs.length >= 2)) {
        const keep = A.cells.length >= B.cells.length ? A : B, drop = keep === A ? B : A;
        drop.cells.forEach(i => { lab[i] = keep.id; }); merged = true; break;
      }
    }
    if (!merged) break; refit();
  }
  // rozpuść drobne połacie (< 12 m²) w sąsiednich, najlepiej pasujących płaszczyznach
  for (let it = 0; it < 10; it++) {
    const small = regs.filter(R => R.cells.length < 12 || (pitchOf(R.pl) > 62 && R.cells.length < 40)).sort((p, q) => p.cells.length - q.cells.length)[0];
    if (!small || regs.length <= 1) break;
    const big = regs.filter(R => R !== small);
    small.cells.forEach(i => {
      const r = Math.floor(i / W), c = i % W; let best = null, bd = 1e9;
      for (const R of big) { const touch = N4.some(([dr, dc]) => { const j = idx(r + dr * 2, c + dc * 2), k = idx(r + dr, c + dc); return (k >= 0 && lab[k] === R.id) || (j >= 0 && lab[j] === R.id); });
        if (!touch) continue; const d = Math.abs(Z[i] - (R.pl.a * X(i) + R.pl.b * Y(i) + R.pl.c)); if (d < bd) { bd = d; best = R; } }
      if (!best) best = big.reduce((p, q) => (Math.abs(Z[i] - (q.pl.a * X(i) + q.pl.b * Y(i) + q.pl.c)) < Math.abs(Z[i] - (p.pl.a * X(i) + p.pl.b * Y(i) + p.pl.c)) ? q : p));
      lab[i] = best.id;
    });
    refit();
  }
  // numeracja od największej
  regs.sort((p, q) => q.cells.length - p.cells.length);
  const remap = new Map(regs.map((R, k) => [R.id, k])); for (const i of comp) lab[i] = remap.has(lab[i]) ? remap.get(lab[i]) : -1; regs.forEach((R, k) => { R.id = k; });

  for (let pass = 0; pass < 4; pass++) for (const i of comp) { if (lab[i] >= 0) continue; const r = Math.floor(i / W), c = i % W; for (const [dr, dc] of N4) { const j = idx(r + dr, c + dc); if (j >= 0 && lab[j] >= 0) { lab[i] = lab[j]; break; } } }
  // ---- połacie ----
  const faces = regs.map(R => {
    const p = pitchOf(R.pl), az = azOf(R.pl), flat = p < 5;
    const ground = R.cells.length; // m² w rzucie (1 m siatka)
    const cx = R.cells.reduce((s, i) => s + X(i), 0) / ground, cy = R.cells.reduce((s, i) => s + Y(i), 0) / ground;
    return { id: R.id, pitch: p, az: flat ? null : az, flat, ground, area: ground / Math.cos(p / DEG), cx, cy, zc: R.pl.a * cx + R.pl.b * cy + R.pl.c, pl: R.pl, rms: R.pl.rms, cells: R.cells.length };
  });
  const F = id => faces[id];
  const zAt = (f, x, y) => f.pl.a * x + f.pl.b * y + f.pl.c;

  // ---- linie wewnętrzne (między połaciami) ----
  const lines = [];
  for (const [k, prs] of adjPairs()) {
    if (prs.length < 2) continue;
    const [a, b] = k.split(':').map(Number), A = F(a), B = F(b);
    if (A.flat && B.flat) continue;
    const mids = prs.map(([i, j]) => [(X(i) + X(j)) / 2, (Y(i) + Y(j)) / 2]);
    const n1 = normal(A.pl), n2 = normal(B.pl);
    let d = [n1[1] * n2[2] - n1[2] * n2[1], n1[2] * n2[0] - n1[0] * n2[2], n1[0] * n2[1] - n1[1] * n2[0]];
    const dh = Math.hypot(d[0], d[1]); if (dh < 1e-6) continue;
    const u = [d[0] / dh, d[1] / dh], v = [-u[1], u[0]], slope = Math.abs(d[2] / dh);
    // wypukłość: czy linia jest wyżej niż wnętrza obu połaci
    const mx = mids.reduce((s, p) => s + p[0], 0) / mids.length, my = mids.reduce((s, p) => s + p[1], 0) / mids.length;
    const zl = (zAt(A, mx, my) + zAt(B, mx, my)) / 2;
    const upA = zAt(A, A.cx, A.cy) < zl - 0.1, upB = zAt(B, B.cx, B.cy) < zl - 0.1;
    const dnA = zAt(A, A.cx, A.cy) > zl + 0.1, dnB = zAt(B, B.cx, B.cy) > zl + 0.1;
    let type = 'zalamanie';
    if (upA && upB) type = slope < 0.14 ? 'kalenica' : 'naroznik';
    else if (dnA && dnB) type = 'kosz';
    if (A.flat || B.flat) type = 'zalamanie';
    segments(mids, u, v, 2.5).forEach(sg => {
      const plan = sg.len, len = plan * Math.sqrt(1 + slope * slope);
      const p0 = [u[0] * sg.m0 + v[0] * sg.s, u[1] * sg.m0 + v[1] * sg.s], p1 = [u[0] * sg.m1 + v[0] * sg.s, u[1] * sg.m1 + v[1] * sg.s];
      lines.push({ type, a, b, plan, len, slope: Math.atan(slope) * DEG, p0, p1, z0: (zAt(A, ...p0) + zAt(B, ...p0)) / 2, z1: (zAt(A, ...p1) + zAt(B, ...p1)) / 2 });
    });
  }
  // ---- krawędzie zewnętrzne (okapy, krawędzie szczytowe) ----
  const edgeBy = new Map(); const outer = [];
  for (const i of comp) {
    const r = Math.floor(i / W), c = i % W;
    for (const [dr, dc] of N4) {
      const j = idx(r + dr, c + dc); if (j >= 0 && inB[j]) continue;
      const o = [dc, -dr]; const f = F(lab[i]); if (!f) continue;
      const pm = [X(i) + o[0] / 2, Y(i) + o[1] / 2];
      outer.push({ i, o, pm, f: f.id, h: zAt(f, ...pm) - ground(i) });
      let cls;
      if (f.flat) cls = 'krawedz_plaska';
      else { const dn = [-f.pl.a, -f.pl.b], l = Math.hypot(...dn); const dot = (dn[0] * o[0] + dn[1] * o[1]) / l; cls = dot > 0.55 ? 'okap' : (dot < -0.55 ? 'krawedz_gorna' : 'krawedz_szczytowa'); }
      const key = f.id + ':' + cls; if (!edgeBy.has(key)) edgeBy.set(key, []); edgeBy.get(key).push(pm);
    }
  }
  for (const [key, P] of edgeBy) {
    const [fid, cls] = [Number(key.split(':')[0]), key.split(':')[1]]; const f = F(fid);
    let u, v; if (f.flat) { // dominujący kierunek z pierwszej połaci spadzistej
      const ref = faces.find(x => !x.flat); const az = ref ? ref.az : 0; u = [Math.cos(az / DEG), -Math.sin(az / DEG)]; v = [-u[1], u[0]];
    } else { const dn = [-f.pl.a, -f.pl.b], l = Math.hypot(...dn); const down = [dn[0] / l, dn[1] / l];
      if (cls === 'okap' || cls === 'krawedz_gorna') { u = [-down[1], down[0]]; v = down; } else { u = down; v = [-down[1], down[0]]; } }
    const slopeF = (cls === 'krawedz_szczytowa') ? 1 / Math.cos(f.pitch / DEG) : 1;
    segments(P, u, v, 2.5).forEach(sg => { if (sg.len < 1.5) return;
      const p0 = [u[0] * sg.m0 + v[0] * sg.s, u[1] * sg.m0 + v[1] * sg.s], p1 = [u[0] * sg.m1 + v[0] * sg.s, u[1] * sg.m1 + v[1] * sg.s];
      lines.push({ type: cls, a: fid, b: null, plan: sg.len, len: sg.len * slopeF, slope: cls === 'krawedz_szczytowa' ? f.pitch : 0, p0, p1, z0: zAt(f, ...p0), z1: zAt(f, ...p1) }); });
  }
  // ---- orientacja budynku i elewacje ----
  const main = faces.find(x => !x.flat) || faces[0];
  const th = main && main.az !== null ? main.az / DEG : 0; // osie budynku: wzdłuż spadku głównej połaci i prostopadle
  const ax = [[Math.sin(th), Math.cos(th)], [Math.cos(th), -Math.sin(th)]];
  const bx = comp.reduce((s, i) => s + X(i), 0) / comp.length, by = comp.reduce((s, i) => s + Y(i), 0) / comp.length;
  const sides = [[], [], [], []]; // +ax0, -ax0, +ax1, -ax1
  outer.forEach(e => {
    const d0 = e.o[0] * ax[0][0] + e.o[1] * ax[0][1], d1 = e.o[0] * ax[1][0] + e.o[1] * ax[1][1];
    const k = Math.abs(d0) >= Math.abs(d1) ? (d0 > 0 ? 0 : 1) : (d1 > 0 ? 2 : 3); sides[k].push(e);
  });
  const compass = a => ['Pn', 'Pn-Wsch', 'Wsch', 'Pd-Wsch', 'Pd', 'Pd-Zach', 'Zach', 'Pn-Zach'][Math.round(((a % 360) + 360) % 360 / 45) % 8];
  const facades = sides.map((E, k) => {
    if (E.length < 2) return null;
    const out = k === 0 ? ax[0] : k === 1 ? [-ax[0][0], -ax[0][1]] : k === 2 ? ax[1] : [-ax[1][0], -ax[1][1]];
    const along = [-out[1], out[0]];
    const ms = E.map(e => e.pm[0] * along[0] + e.pm[1] * along[1]); const len = Math.max(...ms) - Math.min(...ms) + 1;
    const hs = E.map(e => Math.max(0, e.h)); const mean = hs.reduce((s, x) => s + x, 0) / hs.length;
    const eave = percentile(hs, 0.2), top = Math.max(...hs);
    const az = ((Math.atan2(out[0], out[1]) * DEG) + 360) % 360;
    return { side: compass(az), az, len, hEave: eave, hMax: top, area: len * mean };
  }).filter(Boolean);
  // ---- podsumowanie ----
  const sum = t => lines.filter(l => l.type === t).reduce((s, l) => s + l.len, 0);
  const cnt = t => lines.filter(l => l.type === t).length;
  const roofH = Math.max(...comp.map(i => Hn[i]));
  const eaveHs = outer.filter(e => F(e.f) && !F(e.f).flat).map(e => e.h);
  const totals = {
    footprint: comp.length, roofArea: faces.reduce((s, f) => s + f.area, 0), faces: faces.length,
    okap: sum('okap'), kalenica: sum('kalenica'), kosz: sum('kosz'), naroznik: sum('naroznik'), szczyt: sum('krawedz_szczytowa'),
    krawedzPlaska: sum('krawedz_plaska'),
    counts: { okap: cnt('okap'), kalenica: cnt('kalenica'), kosz: cnt('kosz'), naroznik: cnt('naroznik'), szczyt: cnt('krawedz_szczytowa') },
    hRidge: roofH, hEave: eaveHs.length ? percentile(eaveHs, 0.3) : 0, facadeArea: facades.reduce((s, f) => s + f.area, 0)
  };
  return { faces, lines, facades, totals, grid: { W, H, lab, inB, Z, Hn, ground: g0 }, comp };
}

// ---------- dopasowanie kształtów dachu (prostokątny budynek) ----------
const compassPL = a => ['Pn', 'Pn-Wsch', 'Wsch', 'Pd-Wsch', 'Pd', 'Pd-Zach', 'Zach', 'Pn-Zach'][Math.round(((a % 360) + 360) % 360 / 45) % 8];
function area3(P) { // pole wielokąta 3D
  let x = 0, y = 0, z = 0;
  for (let i = 0; i < P.length; i++) { const a = P[i], b = P[(i + 1) % P.length]; x += a[1] * b[2] - a[2] * b[1]; y += a[2] * b[0] - a[0] * b[2]; z += a[0] * b[1] - a[1] * b[0]; }
  return Math.hypot(x, y, z) / 2;
}
function fitPrimitive(comp, X, Y, Z, Hn, groundAt, footprint) {
  const P = comp.map(i => [X(i), Y(i), Hn[i], i]);
  // orientacja: minimalny prostokąt (z odcięciem skrajnych 2%)
  const pct = (a, q) => { const s = a.slice().sort((p, r) => p - r); return s[Math.min(s.length - 1, Math.max(0, Math.round((s.length - 1) * q)))]; };
  let best = null;
  let dList = []; for (let d = 0; d < 90; d += 0.5) dList.push(d);
  if (footprint && footprint.length >= 3) { // kierunek najdłuższej ściany z ewidencji
    let bestE = 0, ang = 0; footprint.forEach((A, k) => { const B = footprint[(k + 1) % footprint.length]; const l = Math.hypot(B[0] - A[0], B[1] - A[1]); if (l > bestE) { bestE = l; ang = Math.atan2(B[1] - A[1], B[0] - A[0]) * DEG; } });
    const a0 = ((ang % 90) + 90) % 90; dList = [-1, -0.5, 0, 0.5, 1].map(x => ((a0 + x) % 90 + 90) % 90);
  }
  for (const d of dList) {
    const t = d / DEG, c = Math.cos(t), s = Math.sin(t);
    const us = P.map(p => p[0] * c + p[1] * s), vs = P.map(p => -p[0] * s + p[1] * c);
    const u0 = pct(us, 0.01) - 0.5, u1 = pct(us, 0.99) + 0.5, v0 = pct(vs, 0.01) - 0.5, v1 = pct(vs, 0.99) + 0.5;
    const A = (u1 - u0) * (v1 - v0); if (!best || A < best.A) best = { A, d, u0, u1, v0, v1 };
  }
  const fill = comp.length / best.A;
  if (fill < 0.78 || comp.length < 30) return null;
  // komórki 1 m „wystają” poza krawędź: zmniejsz prostokąt tak, by pole = liczba komórek dachu
  if (fill < 1) { const k = Math.sqrt(fill), cu = (best.u0 + best.u1) / 2, cv = (best.v0 + best.v1) / 2, hu = (best.u1 - best.u0) / 2 * k, hv = (best.v1 - best.v0) / 2 * k;
    best.u0 = cu - hu; best.u1 = cu + hu; best.v0 = cv - hv; best.v1 = cv + hv; }
  const th = best.d / DEG, ct = Math.cos(th), st = Math.sin(th);
  let { u0, u1, v0, v1 } = best; let L = u1 - u0, B = v1 - v0;
  // L = dłuższy bok wzdłuż osi s
  let swap = false; if (B > L) { swap = true; }
  const toST = p => { const u = p[0] * ct + p[1] * st, v = -p[0] * st + p[1] * ct; return swap ? [v - v0, u - u0] : [u - u0, v - v0]; };
  if (swap) { const t = L; L = B; B = t; }
  const fromST = (s, t) => { const u = swap ? u0 + t : u0 + s, v = swap ? v0 + s : v0 + t; return [u * ct - v * st, u * st + v * ct]; };
  const all = P.map(p => { const [s, t] = toST(p); return [s, t, p[2]]; });
  // krawędzie są rozmyte (siatka 1 m: ściana szczytowa wygląda jak stroma połać) — dopasowuj na wnętrzu
  let pts = all.filter(p => p[0] > 1.0 && p[0] < L - 1.0 && p[1] > 1.0 && p[1] < B - 1.0);
  if (pts.length < 25) pts = all.filter(p => p[0] > 0.3 && p[0] < L - 0.3 && p[1] > 0.3 && p[1] < B - 0.3);
  if (pts.length < 25) return null;
  const tan = deg => Math.tan(deg / DEG);
  // model ogólny: każda strona prostokąta (0: t=0, 1: s=L, 2: t=B, 3: s=0) to połać o kącie p[k] albo szczyt (null)
  const dist = (k, s, t) => k === 0 ? t : k === 1 ? L - s : k === 2 ? B - t : s;
  const hOf = (p, s, t) => { let h = Infinity; for (let k = 0; k < 4; k++) if (p[k] != null) h = Math.min(h, tan(p[k]) * dist(k, s, t)); return h === Infinity ? 0 : h; };
  const score = p => { const r = pts.map(q => q[2] - hOf(p, q[0], q[1])); let e = 0; r.forEach(x => { e += x; }); e /= r.length;
    const d = r.map(x => (x - e) * (x - e)).sort((x, y) => x - y); const k = Math.floor(d.length * 0.88); let ss = 0; for (let i = 0; i < k; i++) ss += d[i];
    const n = p.filter(x => x != null).length;
    // dachy są zwykle symetryczne: kara za różne kąty naprzeciwległych połaci i za „pół-szczyt”
    let asym = 0; for (const [i, j] of [[0, 2], [1, 3]]) { if (p[i] != null && p[j] != null) asym += Math.max(0, Math.abs(p[i] - p[j]) - 4) * 0.004; else if ((p[i] == null) !== (p[j] == null) && n > 1) asym += 0.03; }
    return { rms: Math.sqrt(ss / k), e, pen: (n === 0 ? 0 : 0.02 * n + 0.01) + asym }; };
  const OPTS = [null]; for (let d = 5; d <= 55; d += 1) OPTS.push(d);
  const starts = [[null, null, null, null], [30, null, 30, null], [null, 30, null, 30], [30, 40, 30, 40], [40, 30, 40, 30], [30, null, null, null], [null, null, 30, null], [null, 30, null, null], [null, null, null, 30], [35, 35, 35, 35]];
  let c = null;
  for (const st0 of starts) {
    let p = st0.slice(), sc = score(p), cur = sc.rms + sc.pen;
    for (let it = 0; it < 6; it++) { let improved = false;
      for (let k = 0; k < 4; k++) { let bestV = p[k], bestS = cur, bestR = sc;
        for (const v of OPTS) { if (v === p[k]) continue; const q = p.slice(); q[k] = v; const r = score(q); if (r.rms + r.pen < bestS - 1e-4) { bestS = r.rms + r.pen; bestV = v; bestR = r; } }
        if (bestV !== p[k]) { p[k] = bestV; cur = bestS; sc = bestR; improved = true; } }
      if (!improved) break; }
    if (!c || cur < c.cost) c = { p, cost: cur, raw: sc.rms, e: sc.e };
  }
  if (c.raw > 0.38) return null; // nie pasuje żaden prosty kształt
  const pr = c.p, e = Math.max(0.5, c.e);
  const gArr = comp.map(i => groundAt(i)).sort((x, y) => x - y); const g = gArr[Math.floor(gArr.length / 2)];
  const W3 = (s, t) => { const [x, y] = fromST(s, t); return [x, y, g + e + hOf(pr, s, t)]; };
  const faces = [], lines = [], facades = [];
  const sloped = [0, 1, 2, 3].filter(k => pr[k] != null);
  // wielokąt połaci k: prostokąt przycięty półpłaszczyznami h_k <= h_j
  const clip = (poly, A, Bc, C) => { // zachowaj A*s + Bc*t + C <= 0
    const out = []; for (let i = 0; i < poly.length; i++) { const P = poly[i], Q = poly[(i + 1) % poly.length]; const fp = A * P[0] + Bc * P[1] + C, fq = A * Q[0] + Bc * Q[1] + C;
      if (fp <= 1e-9) out.push(P); if ((fp < -1e-9 && fq > 1e-9) || (fp > 1e-9 && fq < -1e-9)) { const tt = fp / (fp - fq); out.push([P[0] + tt * (Q[0] - P[0]), P[1] + tt * (Q[1] - P[1])]); } }
    return out; };
  const lin = k => { const T = tan(pr[k]); return k === 0 ? [0, T, 0] : k === 1 ? [-T, 0, T * L] : k === 2 ? [0, -T, T * B] : [T, 0, 0]; }; // h = a*s + b*t + c
  const facePoly = {};
  if (!sloped.length) facePoly.flat = [[0, 0], [L, 0], [L, B], [0, B]];
  sloped.forEach(k => { let poly = [[0, 0], [L, 0], [L, B], [0, B]]; const hk = lin(k);
    sloped.forEach(j => { if (j === k || poly.length < 3) return; const hj = lin(j); poly = clip(poly, hk[0] - hj[0], hk[1] - hj[1], hk[2] - hj[2]); });
    // usuń zdublowane wierzchołki
    poly = poly.filter((P, i) => { const Q = poly[(i + 1) % poly.length]; return Math.hypot(P[0] - Q[0], P[1] - Q[1]) > 1e-6; });
    if (poly.length >= 3) facePoly[k] = poly; });
  const keys = Object.keys(facePoly);
  keys.forEach(k => { const V = facePoly[k].map(([s, t]) => W3(s, t)); const area = area3(V); if (area < 0.05) return;
    const pl = fitPlane(V) || { a: 0, b: 0, c: V[0][2] }; const p = pitchOf(pl), flat = p < 5;
    const cx = V.reduce((q, v) => q + v[0], 0) / V.length, cy = V.reduce((q, v) => q + v[1], 0) / V.length, zc = V.reduce((q, v) => q + v[2], 0) / V.length;
    faces.push({ id: faces.length, side: k, pitch: p, az: flat ? null : azOf(pl), flat, ground: area * Math.cos(p / DEG), area, cx, cy, zc, pl, poly: V, rms: c.raw, cells: 0, st: facePoly[k] }); });
  const onSide = (P) => { const r = []; if (Math.abs(P[1]) < 1e-6) r.push(0); if (Math.abs(P[0] - L) < 1e-6) r.push(1); if (Math.abs(P[1] - B) < 1e-6) r.push(2); if (Math.abs(P[0]) < 1e-6) r.push(3); return r; };
  const addLine = (type, P, Q) => { const A = W3(...P), Bv = W3(...Q); const plan = Math.hypot(Bv[0] - A[0], Bv[1] - A[1]), len = Math.hypot(plan, Bv[2] - A[2]); if (len < 0.25) return; lines.push({ type, plan, len, slope: Math.atan2(Math.abs(Bv[2] - A[2]), plan) * DEG, p0: [A[0], A[1]], p1: [Bv[0], Bv[1]], z0: A[2], z1: Bv[2] }); };
  const seen = new Set();
  faces.forEach(f => { const poly = f.st;
    poly.forEach((P, i) => { const Q = poly[(i + 1) % poly.length]; const sP = onSide(P), sQ = onSide(Q); const common = sP.filter(x => sQ.includes(x));
      if (common.length) { const sd = common[0]; addLine(f.side === 'flat' ? 'krawedz_plaska' : (+f.side === sd ? 'okap' : ((+f.side + 2) % 4 === sd ? 'krawedz_gorna' : 'krawedz_szczytowa')), P, Q); return; }
      const key = [P, Q].map(v => v.map(x => x.toFixed(3)).join(',')).sort().join('|'); if (seen.has(key)) return; seen.add(key);
      const A = W3(...P), Bv = W3(...Q); const sl = Math.abs(Bv[2] - A[2]) / Math.max(1e-6, Math.hypot(Bv[0] - A[0], Bv[1] - A[1]));
      addLine(sl < 0.12 ? 'kalenica' : 'naroznik', P, Q); }); });
  // elewacje: profil wysokości wzdłuż każdego boku
  const sideDefs = [[[0, 0], [L, 0], [0, -1]], [[L, 0], [L, B], [1, 0]], [[L, B], [0, B], [0, 1]], [[0, B], [0, 0], [-1, 0]]];
  sideDefs.forEach(([a0, b0, nn]) => { const len = Math.hypot(b0[0] - a0[0], b0[1] - a0[1]); let sum = 0, mx = 0; const n = 40;
    for (let i = 0; i <= n; i++) { const tt = i / n, s0 = a0[0] + (b0[0] - a0[0]) * tt, t0 = a0[1] + (b0[1] - a0[1]) * tt; const h = e + hOf(pr, s0, t0); sum += (i === 0 || i === n) ? h / 2 : h; mx = Math.max(mx, h); }
    const p0 = fromST(...a0), p1 = fromST(a0[0] + nn[0], a0[1] + nn[1]); const az = ((Math.atan2(p1[0] - p0[0], p1[1] - p0[1]) * DEG) + 360) % 360;
    facades.push({ side: compassPL(az), az, len, hEave: e, hMax: mx, area: len * sum / n }); });
  const nS = sloped.length; const gab = [0, 1, 2, 3].filter(k => pr[k] == null).length;
  const ridgeLen = lines.filter(l => l.type === 'kalenica').reduce((q, l) => q + l.len, 0);
  const roofType = nS === 0 ? 'płaski' : nS === 1 ? 'jednospadowy' : nS === 2 && gab === 2 && ((pr[0] != null && pr[2] != null) || (pr[1] != null && pr[3] != null)) ? 'dwuspadowy' : nS === 4 ? (ridgeLen > 0.3 ? 'czterospadowy' : 'namiotowy (kopertowy)') : nS === 3 ? 'trzyspadowy' : 'złożony';
  const T = roofType;
  const sum = t => lines.filter(l => l.type === t).reduce((s, l) => s + l.len, 0);
  const cnt = t => lines.filter(l => l.type === t).length;
  const totals = {
    roofType, pitches: pr, fitRms: c.raw, footprint: L * B, roofArea: faces.reduce((s, f) => s + f.area, 0), faces: faces.length,
    okap: sum('okap'), kalenica: sum('kalenica'), kosz: sum('kosz'), naroznik: sum('naroznik'), szczyt: sum('krawedz_szczytowa'), krawedzPlaska: sum('krawedz_plaska'),
    counts: { okap: cnt('okap'), kalenica: cnt('kalenica'), kosz: cnt('kosz'), naroznik: cnt('naroznik'), szczyt: cnt('krawedz_szczytowa') },
    hRidge: e + Math.max(0, ...faces.flatMap(f => f.poly.map(v => v[2] - g - e))), hEave: e, facadeArea: facades.reduce((s, f) => s + f.area, 0)
  };
  return { faces, lines, facades, totals, primitive: T, groundZ: g, outline: [[0, 0], [L, 0], [L, B], [0, B]].map(([s, t]) => fromST(s, t)) };
}

root.LidarRoof = { analyze, fitPlane };
})(typeof window !== 'undefined' ? window : globalThis);
