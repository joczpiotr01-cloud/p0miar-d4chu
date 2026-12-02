// Układ PUWG 1992 (EPSG:2180) <-> WGS84 oraz pobieranie siatek wysokości GUGiK przez proxy.
(function (root) {
'use strict';
const a = 6378137.0, f = 1 / 298.257222101, k0 = 0.9993, lon0 = 19 * Math.PI / 180, FE = 500000, FN = -5300000;
const n = f / (2 - f), A = a / (1 + n) * (1 + n * n / 4 + n ** 4 / 64);
const al = [n / 2 - 2 * n * n / 3 + 5 * n ** 3 / 16, 13 * n * n / 48 - 3 * n ** 3 / 5, 61 * n ** 3 / 240];
const be = [n / 2 - 2 * n * n / 3 + 37 * n ** 3 / 96, n * n / 48 + n ** 3 / 15, 17 * n ** 3 / 480];
const de = [2 * n - 2 * n * n / 3 - 2 * n ** 3, 7 * n * n / 3 - 8 * n ** 3 / 5, 56 * n ** 3 / 15];
function to2180(lat, lon) {
  const phi = lat * Math.PI / 180, lam = lon * Math.PI / 180 - lon0, c = 2 * Math.sqrt(n) / (1 + n);
  const t = Math.sinh(Math.atanh(Math.sin(phi)) - c * Math.atanh(c * Math.sin(phi)));
  const xi = Math.atan2(t, Math.cos(lam)), eta = Math.atanh(Math.sin(lam) / Math.sqrt(1 + t * t));
  let E = eta, N = xi;
  for (let j = 0; j < 3; j++) { const k = 2 * (j + 1); E += al[j] * Math.cos(k * xi) * Math.sinh(k * eta); N += al[j] * Math.sin(k * xi) * Math.cosh(k * eta); }
  return [FE + k0 * A * E, FN + k0 * A * N];
}
function from2180(x, y) {
  const xi = (y - FN) / (k0 * A), eta = (x - FE) / (k0 * A);
  let xp = xi, ep = eta;
  for (let j = 0; j < 3; j++) { const k = 2 * (j + 1); xp -= be[j] * Math.sin(k * xi) * Math.cosh(k * eta); ep -= be[j] * Math.cos(k * xi) * Math.sinh(k * eta); }
  const chi = Math.asin(Math.sin(xp) / Math.cosh(ep));
  let phi = chi; for (let j = 0; j < 3; j++) phi += de[j] * Math.sin(2 * (j + 1) * chi);
  return [phi * 180 / Math.PI, (lon0 + Math.atan2(Math.sinh(ep), Math.cos(xp))) * 180 / Math.PI];
}
// parsowanie Arc/Info ASCII Grid (również z odpowiedzi multipart WCS)
function parseAsc(text) {
  const i = text.search(/ncols/i); if (i < 0) throw new Error('Brak danych wysokościowych dla tego miejsca.');
  const L = text.slice(i).split(/\r?\n/); const h = {}; let k = 0;
  for (; k < L.length; k++) { const m = L[k].trim().match(/^([a-zA-Z_]+)\s+(-?[\d.eE+-]+)$/); if (!m) break; h[m[1].toLowerCase()] = +m[2]; }
  const nodata = h.nodata_value ?? -9999; const out = new Float32Array(h.ncols * h.nrows); let p = 0;
  for (; k < L.length && p < out.length; k++) { const line = L[k].trim(); if (!line || line.startsWith('--')) continue; for (const s of line.split(/\s+/)) { if (p >= out.length) break; const v = +s; out[p++] = (v === nodata || !isFinite(v)) ? NaN : v; } }
  return { W: h.ncols, H: h.nrows, x0: h.xllcorner, y0: h.yllcorner, cell: h.cellsize, data: out };
}
const WCS = {
  dsm: ['https://mapy.geoportal.gov.pl/wss/service/PZGIK/NMPT/GRID1/WCS/DigitalSurfaceModel', 'DSM_PL-EVRF2007-NH'],
  dtm: ['https://mapy.geoportal.gov.pl/wss/service/PZGIK/NMT/GRID1/WCS/DigitalTerrainModel', 'DTM_PL-EVRF2007-NH']
};
async function fetchGrid(kind, box, proxy) {
  const [url, cov] = WCS[kind];
  const u = url + '?SERVICE=WCS&VERSION=2.0.1&REQUEST=GetCoverage&COVERAGEID=' + cov + '&FORMAT=image/x-aaigrid&SUBSET=x(' + box[0] + ',' + box[2] + ')&SUBSET=y(' + box[1] + ',' + box[3] + ')';
  const r = await fetch(proxy.url + '?u=' + encodeURIComponent(u), { headers: proxy.headers });
  if (!r.ok) throw new Error('Serwer danych GUGiK odpowiedział błędem (' + r.status + '). Spróbuj ponownie za chwilę.');
  return parseAsc(await r.text());
}
// siatka 1 m: NMPT (0,5 m -> średnia 2x2) i NMT próbkowany po współrzędnych
async function loadGrids(lat, lng, half, proxy) {
  const [cx, cy] = to2180(lat, lng); const x0 = Math.round(cx) - half, y0 = Math.round(cy) - half, x1 = x0 + 2 * half, y1 = y0 + 2 * half;
  const [dsm, dtm] = await Promise.all([fetchGrid('dsm', [x0, y0, x1, y1], proxy), fetchGrid('dtm', [x0, y0, x1, y1], proxy).catch(() => null)]);
  const W = Math.round((x1 - x0)), H = Math.round((y1 - y0)); const Z = new Float32Array(W * H).fill(NaN), G = dtm ? new Float32Array(W * H).fill(NaN) : null;
  const sample = (g, x, y) => { const c = Math.floor((x - g.x0) / g.cell), r = Math.floor((g.y0 + g.H * g.cell - y) / g.cell); return (c < 0 || r < 0 || c >= g.W || r >= g.H) ? NaN : g.data[r * g.W + c]; };
  for (let r = 0; r < H; r++) for (let c = 0; c < W; c++) {
    const x = x0 + c, y = y1 - r; // lewy górny róg komórki 1 m
    let s = 0, k = 0;
    for (const dx of [0.25, 0.75]) for (const dy of [0.25, 0.75]) { const v = sample(dsm, x + dx, y - dy); if (Number.isFinite(v)) { s += v; k++; } }
    Z[r * W + c] = k ? s / k : NaN;
    if (G) G[r * W + c] = sample(dtm, x + 0.5, y - 0.5);
  }
  if (!Array.from(Z).some(Number.isFinite)) throw new Error('Brak danych wysokościowych dla tego miejsca.');
  return { Z, G, W, H, x0, y1, cr: Math.round(y1 - cy), cc: Math.round(cx - x0) };
}
// obrysy budynków z ewidencji (EGiB, usługa zbiorcza GUGiK)
const RODZAJ = { m: 'mieszkalny', g: 'gospodarczy', t: 'garaż / transportu', h: 'handlowo-usługowy', b: 'biurowy', p: 'przemysłowy', s: 'szpitalny', k: 'kultury', z: 'zbiornik/silos', e: 'oświatowy', i: 'inny niemieszkalny' };
async function fetchBuildings(box, proxy) {
  const [x0, y0, x1, y1] = box;
  const u = 'https://mapy.geoportal.gov.pl/wss/service/PZGIK/EGIB/WFS/UslugaZbiorcza?SERVICE=WFS&VERSION=2.0.0&REQUEST=GetFeature&TYPENAMES=ms:budynki&SRSNAME=EPSG:2180&BBOX=' + [y0, x0, y1, x1].join(',') + ',urn:ogc:def:crs:EPSG::2180';
  const r = await fetch(proxy.url + '?u=' + encodeURIComponent(u), { headers: proxy.headers });
  if (!r.ok) return [];
  const t = await r.text();
  return t.split('<ms:budynki').slice(1).map(ch => {
    const id = (ch.match(/<ms:ID_BUDYNKU>([^<]*)/) || [])[1] || '';
    const rodzaj = (ch.match(/<ms:RODZAJ>([^<]*)/) || [])[1] || '';
    const pl = (ch.match(/<gml:posList[^>]*>([^<]+)/) || [])[1]; if (!pl) return null;
    const v = pl.trim().split(/\s+/).map(Number); const poly = [];
    for (let i = 0; i + 1 < v.length; i += 2) poly.push([v[i + 1], v[i]]); // [E, N]
    if (poly.length > 3 && poly[0][0] === poly[poly.length - 1][0] && poly[0][1] === poly[poly.length - 1][1]) poly.pop();
    return { id, rodzaj, rodzajPL: RODZAJ[rodzaj] || '', poly };
  }).filter(b => b && b.poly.length >= 3);
}
function pointInPoly(p, poly) { let c = false; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { const a = poly[i], b = poly[j]; if (((a[1] > p[1]) !== (b[1] > p[1])) && (p[0] < (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]) + a[0])) c = !c; } return c; }
function distToPoly(p, poly) { let d = Infinity; for (let i = 0; i < poly.length; i++) { const a = poly[i], b = poly[(i + 1) % poly.length]; const dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy || 1; const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L2)); d = Math.min(d, Math.hypot(a[0] + t * dx - p[0], a[1] + t * dy - p[1])); } return d; }
root.Geo2180 = { to2180, from2180, parseAsc, loadGrids, fetchBuildings, pointInPoly, distToPoly };
})(typeof window !== 'undefined' ? window : globalThis);
