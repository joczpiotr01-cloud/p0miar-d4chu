(() => {
'use strict';
const C = window.APP_CONFIG || {};
const DEMO = !C.supabaseUrl || !C.supabaseKey;
const app = document.getElementById('app');
const COLORS = ['#ff5a36', '#ffd23f', '#3ddc97', '#4cc9f0', '#c77dff', '#ff8fab'];

// ---------- narzędzia ----------
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (n, d = 1) => (+n || 0).toLocaleString('pl-PL', { minimumFractionDigits: d, maximumFractionDigits: d });
const dateStr = iso => { try { return new Date(iso).toLocaleDateString('pl-PL'); } catch (e) { return ''; } };
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now() + '-' + Math.random().toString(16).slice(2));
const dirName = a => ['Pn', 'Pn-Wsch', 'Wsch', 'Pd-Wsch', 'Pd', 'Pd-Zach', 'Zach', 'Pn-Zach'][Math.round((((a || 0) % 360) + 360) % 360 / 45) % 8];
const lsGet = (k, d) => { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} };
let toastT;
function toast(msg, isErr) {
  let t = document.querySelector('.toast');
  if (!t) { t = document.createElement('div'); t.className = 'toast'; document.body.appendChild(t); }
  t.textContent = msg; t.classList.toggle('e', !!isErr); t.hidden = false;
  clearTimeout(toastT); toastT = setTimeout(() => { t.hidden = true; }, isErr ? 6000 : 3000);
}

// ---------- dane: Supabase albo tryb demo ----------
const db = DEMO ? (() => {
  return {
    async user() { return { email: 'demo@lokalnie' }; },
    async signIn() {}, async signOut() {}, async token() { return null; }, async setPassword() { throw new Error('W trybie demo nie ma kont.'); },
    async profile() { return lsGet('pd_profile', {}); },
    async saveProfile(p) { lsSet('pd_profile', p); },
    async list() { return lsGet('pd_items', []).sort((a, b) => (b.created_at > a.created_at ? 1 : -1)); },
    async get(id) { return lsGet('pd_items', []).find(x => x.id === id) || null; },
    async save(m) {
      const all = lsGet('pd_items', []); const now = new Date().toISOString();
      if (!m.id) { m.id = uid(); m.created_at = now; m.number = all.reduce((x, y) => Math.max(x, y.number || 0), 0) + 1; all.push(m); }
      else { const i = all.findIndex(x => x.id === m.id); if (i >= 0) all[i] = m; else all.push(m); }
      m.updated_at = now; lsSet('pd_items', all); return m;
    },
    async remove(id) { lsSet('pd_items', lsGet('pd_items', []).filter(x => x.id !== id)); }
  };
})() : (() => {
  const sb = window.supabase.createClient(C.supabaseUrl, C.supabaseKey);
  const me = async () => (await sb.auth.getSession()).data.session?.user || null;
  const chk = r => { if (r.error) throw new Error(r.error.message); return r.data; };
  const fromRow = r => r && Object.assign({}, r.data || {}, { id: r.id, number: r.number, created_at: r.created_at, updated_at: r.updated_at });
  return {
    user: me,
    async signIn(email, pw) { chk(await sb.auth.signInWithPassword({ email, password: pw })); },
    async signOut() { await sb.auth.signOut(); },
    async token() { return (await sb.auth.getSession()).data.session?.access_token || C.supabaseKey; },
    async setPassword(pw) { chk(await sb.auth.updateUser({ password: pw })); },
    async profile() { const u = await me(); const d = chk(await sb.from('profiles').select('data').eq('id', u.id).maybeSingle()); return (d && d.data) || {}; },
    async saveProfile(p) { const u = await me(); chk(await sb.from('profiles').upsert({ id: u.id, data: p, updated_at: new Date().toISOString() })); },
    async list() { return chk(await sb.from('measurements').select('*').order('created_at', { ascending: false })).map(fromRow); },
    async get(id) { return fromRow(chk(await sb.from('measurements').select('*').eq('id', id).maybeSingle())); },
    async save(m) {
      const { id, number, created_at, updated_at, ...data } = m;
      const cols = { data, client_name: m.client?.name || '', address: m.address || '', area: +(m.roof?.area || 0), updated_at: new Date().toISOString() };
      let row;
      if (!id) {
        const last = chk(await sb.from('measurements').select('number').order('number', { ascending: false }).limit(1));
        cols.number = ((last[0] && last[0].number) || 0) + 1;
        row = chk(await sb.from('measurements').insert(cols).select().single());
      } else row = chk(await sb.from('measurements').update(cols).eq('id', id).select().single());
      return fromRow(row);
    },
    async remove(id) { chk(await sb.from('measurements').delete().eq('id', id)); }
  };
})();

// ---------- Geoportal (ortofotomapa GUGiK, WMS w EPSG:3857) ----------
const E = 20037508.342789244;
const WMS = {
  geo: 'https://mapy.geoportal.gov.pl/wss/service/PZGIK/ORTO/WMS/StandardResolution',
  geohd: 'https://mapy.geoportal.gov.pl/wss/service/PZGIK/ORTO/WMS/HighResolution'
};
const merc = (lat, lng) => [6378137 * lng * Math.PI / 180, 6378137 * Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360))];
const wmsUrl = (base, b, w, h) => base + '?SERVICE=WMS&VERSION=1.1.1&REQUEST=GetMap&LAYERS=Raster&STYLES=&SRS=EPSG:3857&BBOX=' + b.map(v => v.toFixed(2)).join(',') + '&WIDTH=' + w + '&HEIGHT=' + h + '&FORMAT=image/jpeg';
function wmsType(base, name) {
  return new google.maps.ImageMapType({
    name, alt: name, tileSize: new google.maps.Size(256, 256), maxZoom: 22, minZoom: 6,
    getTileUrl: (c, z) => {
      const n = 2 ** z; if (c.y < 0 || c.y >= n) return null;
      const x = ((c.x % n) + n) % n, s = 2 * E / n, minx = -E + x * s, maxy = E - c.y * s;
      return wmsUrl(base, [minx, maxy - s, minx + s, maxy], 512, 512);
    }
  });
}

// ---------- Google ----------
let gP = null;
function loadGoogle() {
  if (!C.googleKey) return Promise.reject(new Error('Brak klucza Google w pliku config.js.'));
  if (gP) return gP;
  gP = new Promise((res, rej) => {
    window.__gmInit = () => res(window.google);
    window.gm_authFailure = () => toast('Google odrzucił klucz API. Sprawdź włączone API i ograniczenia klucza (adres strony).', true);
    const s = document.createElement('script');
    s.src = 'https://maps.googleapis.com/maps/api/js?key=' + encodeURIComponent(C.googleKey) + '&libraries=geometry&language=pl&region=PL&loading=async&callback=__gmInit';
    s.async = true; s.onerror = () => { gP = null; rej(new Error('Nie udało się wczytać Google Maps.')); };
    document.head.appendChild(s);
  });
  return gP;
}
async function fetchSolar(lat, lng) {
  let err;
  for (const q of ['BASE', 'LOW']) {
    const r = await fetch('https://solar.googleapis.com/v1/buildingInsights:findClosest?location.latitude=' + lat.toFixed(6) + '&location.longitude=' + lng.toFixed(6) + '&requiredQuality=' + q + '&key=' + encodeURIComponent(C.googleKey));
    const d = await r.json().catch(() => ({}));
    if (r.ok) return d;
    err = d.error || {};
    if (r.status === 404) break;
  }
  throw new Error(err && err.status === 'NOT_FOUND' ? 'Google nie ma danych tego budynku — obrysuj dach ręcznie.' : (err && err.message) || 'Błąd Solar API.');
}

// ---------- obliczenia ----------
const cosD = d => Math.cos(Math.min(Math.max(+d || 0, 0), 75) * Math.PI / 180);
function polyCalc(p) {
  const g = google.maps.geometry.spherical;
  const path = p.path.map(([lat, lng]) => new google.maps.LatLng(lat, lng));
  const ground = path.length > 2 ? g.computeArea(path) : 0;
  const edges = path.map((pt, i) => g.computeDistanceBetween(pt, path[(i + 1) % path.length]));
  return { ground, real: ground / cosD(p.pitch), edges, perim: edges.reduce((a, b) => a + b, 0) };
}
// usuwa szum z modelu: małe płaty dużo poniżej okapu (daszki, parapety, ściana) i ich linie
function cleanBuilding(b) {
  if (!b || b._clean >= 3 || !b.faces || !b.faces.length || !b.faces[0].poly || !b.totals) return b;
  const g = b.groundZ, cut = (b.totals.hEave || 0) - 1.0;
  const zmax = f => Math.max(...f.poly.map(p => p[2])) - g;
  // szum: małe płaty pod okapem (<3 m²) oraz fragmenty do 6 m² leżące ponad 1,5 m poniżej okapu (daszki, rampy, śmietniki)
  const bad = b.faces.filter(f => (f.area < 3 && zmax(f) < cut) || (f.area < 6 && zmax(f) < cut - 0.5));
  if (bad.length && bad.length < b.faces.length) {
    const V = bad.flatMap(f => f.poly);
    const near = (p, z) => V.some(v => Math.hypot(v[0] - p[0], v[1] - p[1]) < 0.25 && Math.abs(v[2] - z) < 0.3);
    b.faces = b.faces.filter(f => !bad.includes(f));
    b.lines = (b.lines || []).filter(L => !(near(L.p0, L.z0) && near(L.p1, L.z1)) && !((L.z0 + L.z1) / 2 - g < cut && L.len < 2.5 && (near(L.p0, L.z0) || near(L.p1, L.z1))));
    const sum = t => b.lines.filter(l => l.type === t).reduce((s, l) => s + l.len, 0);
    Object.assign(b.totals, { roofArea: b.faces.reduce((s, f) => s + f.area, 0), okap: sum('okap'), kalenica: sum('kalenica'), kosz: sum('kosz'), naroznik: sum('naroznik'), szczyt: sum('krawedz_szczytowa') });
  }
  // kominy: odrzuć duże „klocki” (korony drzew, wyższe ściany sąsiadów) — komin ma najwyżej ok. 2,2 m boku
  if (b.chimneys) b.chimneys = b.chimneys.filter(c => Math.max(c.w, c.d) <= 2.2 && c.w * c.d <= 3.5);
  b._clean = 3; return b;
}
function recompute(m) {
  const r = m.roof; (r.lidar || []).forEach(cleanBuilding);
  r.solarArea = (r.segs || []).reduce((s, x) => s + (x.area || 0), 0);
  r.solarGround = (r.segs || []).reduce((s, x) => s + (x.ground || 0), 0);
  if (window.google && google.maps && google.maps.geometry) {
    r.polyArea = 0; r.polyGround = 0;
    (r.polys || []).forEach(p => { const c = polyCalc(p); p.calc = { ground: c.ground, real: c.real, edges: c.edges, perim: c.perim }; r.polyArea += c.real; r.polyGround += c.ground; });
  }
  r.lidarArea = (r.lidar || []).reduce((s, b) => s + (b.totals ? b.totals.roofArea : 0), 0);
  if (r.use === 'lidar') r.area = r.lidarArea + (r.polyArea || 0); // + dobudówki dorysowane ręcznie
  else if (r.use === 'solar') r.area = r.solarArea;
  else if (r.use === 'obrys') r.area = r.polyArea || 0;
}
const newMeasurement = () => ({ client: { name: '', phone: '' }, address: '', notes: '', loc: null, roof: { use: '', area: 0, segs: [], polys: [], lidar: [], imageryDate: '', imageryQuality: '' } });

// ---------- widoki ----------
let profile = {};
function shell(inner) {
  return (DEMO ? '<div class="demo">Tryb demo — pomiary zapisują się tylko w tej przeglądarce. Uzupełnij config.js, żeby włączyć logowanie.</div>' : '') +
    `<header class="top"><div class="brand"><img src="https://www.dachkowalscy.pl/images/logo.svg" alt="Grupa Dekarska Kowalscy" onerror="this.remove()"><div><b>Pomiar dachu</b><small>Dachy to nasza tradycja</small></div><span class="ea">EARLY ACCESS</span></div><nav><a class="btn ghost" href="#lista">Pomiary</a><a class="btn ghost" href="#nowy">Nowy pomiar</a><a class="btn ghost" href="#ustawienia">Ustawienia</a>${DEMO ? '' : '<button class="ghost" id="logout">Wyloguj</button>'}</nav></header><main class="wrap">${inner}</main>`;
}
function bindShell() { const b = document.getElementById('logout'); if (b) b.onclick = async () => { await db.signOut(); location.hash = ''; route(); }; }

function viewLogin(msg) {
  app.innerHTML = `<div class="login card" style="border-top:5px solid var(--acc)"><img src="https://www.dachkowalscy.pl/images/logo.svg" alt="Grupa Dekarska Kowalscy" style="height:54px;margin-bottom:10px" onerror="this.remove()"><h2 style="font-size:24px;margin:0">Pomiar dachu z danych LiDAR</h2><p class="mut">Wersja <b style="color:var(--acc)">early access</b> dla Grupy Dekarskiej Kowalscy. Zaloguj się danymi, które dostałeś.</p>
  <form id="lf"><label for="em">E-mail</label><input id="em" type="email" autocomplete="username" required>
  <label for="pw">Hasło</label><input id="pw" type="password" autocomplete="current-password" required>
  <p class="err" id="le">${esc(msg || '')}</p><button style="width:100%">Zaloguj</button></form></div>`;
  document.getElementById('lf').onsubmit = async e => {
    e.preventDefault(); const le = document.getElementById('le'); le.textContent = 'Loguję…';
    try { await db.signIn(document.getElementById('em').value.trim(), document.getElementById('pw').value); location.hash = '#lista'; route(); }
    catch (err) { le.textContent = /invalid/i.test(err.message) ? 'Nieprawidłowy e-mail lub hasło.' : err.message; }
  };
}

async function viewList() {
  app.innerHTML = shell('<p class="mut">Wczytuję…</p>'); bindShell();
  let items = [];
  try { items = await db.list(); } catch (e) { toast(e.message, true); }
  const rows = q => items.filter(m => !q || (m.client?.name + ' ' + m.address).toLowerCase().includes(q)).map(m =>
    `<tr data-id="${esc(m.id)}"><td class="num" style="text-align:left">${esc(m.number)}</td><td class="hide-s">${esc(dateStr(m.created_at))}</td><td><b>${esc(m.client?.name || '—')}</b><br><span class="mut">${esc(m.address || '')}</span></td><td class="num">${fmt(m.roof?.area)} m²</td></tr>`).join('');
  app.querySelector('main').innerHTML = `<div class="listhead"><h1>Pomiary</h1><input id="q" placeholder="Szukaj klienta lub adresu" aria-label="Szukaj"><a class="btn" href="#nowy">Nowy pomiar</a></div>
   <div class="card" style="padding:0 8px">${items.length ? `<table><thead><tr><th>Nr</th><th class="hide-s">Data</th><th>Klient / adres</th><th class="num">Dach</th></tr></thead><tbody id="tb">${rows('')}</tbody></table>`
   : '<p style="padding:24px 8px" class="mut">Nie masz jeszcze pomiarów. Kliknij „Nowy pomiar”, wpisz adres i odczytaj dach.</p>'}</div>`;
  const tb = document.getElementById('tb');
  if (tb) {
    tb.onclick = e => { const tr = e.target.closest('tr'); if (tr) location.hash = '#pomiar-' + tr.dataset.id; };
    document.getElementById('q').oninput = e => { tb.innerHTML = rows(e.target.value.toLowerCase().trim()); };
  }
}

async function viewSettings() {
  app.innerHTML = shell(`<div class="card" style="max-width:560px">
   <h2>Dane do raportu</h2><label for="fn">Nazwa firmy</label><input id="fn" value="${esc(profile.firm || '')}">
   <label for="fc">Telefon / e-mail w stopce raportu</label><input id="fc" value="${esc(profile.contact || '')}">
   <label for="dp">Domyślny kąt dachu przy obrysie (°)</label><input id="dp" type="number" inputmode="decimal" value="${esc(profile.defPitch ?? 35)}">
   <h2 style="margin-top:20px">Serwer 3D (roofer)</h2><p class="mut" style="margin:0">Adres i klucz pokazuje plik adres.bat na komputerze z serwerem. Puste = pomiar uproszczony w przeglądarce.</p>
   <label for="srv">Adres serwera</label><input id="srv" placeholder="https://…trycloudflare.com" value="${esc(profile.server || '')}">
   <label for="srk">Klucz serwera</label><input id="srk" value="${esc(profile.serverKey || '')}">
   <div class="tools"><button id="sv">Zapisz</button><button class="sec" id="stest">Sprawdź połączenie</button></div>
   <h2 style="margin-top:20px">Dane LiDAR dla okolicy</h2><p class="mut" style="margin:0">Pobiera na serwer chmury punktów dla: Józefów, Otwock, Michalin, Celestynów, Karczew, Wiązowna (ok. 2,5 km wokół). Kilka GB — zrób to raz, np. dzień przed pokazem. Potem pomiary w tej okolicy trwają kilka sekund.</p>
   <div class="tools"><button class="sec" id="pref">Pobierz dane dla okolicy</button><span class="mut" id="prefst" style="align-self:center"></span></div>
   ${DEMO ? '' : `<h2 style="margin-top:20px">Zmiana hasła</h2><label for="np">Nowe hasło (min. 8 znaków)</label><input id="np" type="password" autocomplete="new-password"><div class="tools"><button class="sec" id="cp">Zmień hasło</button></div>`}</div>`);
  bindShell();
  document.getElementById('sv').onclick = async () => {
    profile = Object.assign({}, profile, { firm: document.getElementById('fn').value.trim(), contact: document.getElementById('fc').value.trim(), defPitch: +document.getElementById('dp').value || 35, server: document.getElementById('srv').value.trim().replace(/\/+$/, ''), serverKey: document.getElementById('srk').value.trim() });
    try { await db.saveProfile(profile); toast('Zapisano.');  } catch (e) { toast(e.message, true); }
  };
  document.getElementById('stest').onclick = async () => {
    const u = document.getElementById('srv').value.trim().replace(/\/+$/, ''); if (!u) { toast('Wpisz adres serwera.', true); return; }
    try { const r = await fetch(u + '/'); const j = await r.json(); if (!j.ok) throw new Error();
      const k = await fetch(u + '/reconstruct', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + document.getElementById('srk').value.trim() }, body: JSON.stringify({ lat: 0, lng: 0 }) });
      if (k.status === 401) toast('Serwer działa, ale KLUCZ jest nieprawidłowy.', true); else toast('Serwer działa ✓ i klucz jest poprawny.'); }
    catch (e) { toast('Brak połączenia z serwerem. Czy komputer i Docker są włączone, a adres aktualny?', true); }
  };
  const prefStatus = async () => { const u = (profile.server || '').replace(/\/+$/, ''); if (!u) return; try { const j = await (await fetch(u + '/prefetch')).json(); const el = document.getElementById('prefst'); if (!el) return;
      el.textContent = (j.running ? 'Pobieram ' + (j.area ? '(' + j.area + ') ' : '') + j.done + ' / ' + (j.total || '?') + ' arkuszy… ' : 'Na serwerze: ') + j.cache_files + ' arkuszy (' + j.cache_gb + ' GB)' + (j.errors ? ', błędy: ' + j.errors : '');
      if (j.running) setTimeout(prefStatus, 5000); } catch (e) {} };
  prefStatus();
  document.getElementById('pref').onclick = async () => { const u = (profile.server || '').replace(/\/+$/, ''); if (!u) { toast('Najpierw zapisz adres serwera.', true); return; }
    try { const r = await fetch(u + '/prefetch', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (profile.serverKey || '') }, body: JSON.stringify({}) });
      if (r.status === 401) { toast('Nieprawidłowy klucz serwera.', true); return; } toast('Pobieranie ruszyło — możesz zamknąć tę stronę, serwer pobiera w tle.'); setTimeout(prefStatus, 2000); }
    catch (e) { toast('Brak połączenia z serwerem.', true); } };
  const cp = document.getElementById('cp');
  if (cp) cp.onclick = async () => {
    const v = document.getElementById('np').value; if (v.length < 8) { toast('Hasło musi mieć min. 8 znaków.', true); return; }
    try { await db.setPassword(v); toast('Hasło zmienione.'); document.getElementById('np').value = ''; } catch (e) { toast(e.message, true); }
  };
}

// ----- edytor pomiaru -----
let ed = null;
async function viewEditor(id) {
  let m = newMeasurement();
  if (id) { try { m = await db.get(id); } catch (e) { toast(e.message, true); } if (!m) { toast('Nie znaleziono pomiaru.', true); location.hash = '#lista'; return; } }
  m.roof = Object.assign(newMeasurement().roof, m.roof || {}); m.client = Object.assign({ name: '', phone: '' }, m.client || {});
  ed = { m, map: null, rects: [], polys: [], labels: [], drawing: null, dirty: false };
  app.innerHTML = shell(`<div class="ed">
   <section>
     <form class="search" id="sf"><input id="addr" placeholder="Adres, np. Lipowa 5, Wadowice" value="${esc(m.address)}" aria-label="Adres"><button>Szukaj</button></form>
     <div class="mapbox"><div class="m" id="map"></div><div class="cross"></div><div class="hint" id="hint" hidden></div></div>
     <div class="tools"><button id="bLidar">Zmierz 3D (LiDAR)</button><button class="sec" id="bSolar">Dane Google</button><button class="sec" id="bDraw">Obrysuj ręcznie</button><button class="sec" id="bUndo" hidden>Cofnij punkt</button><button id="bDone" hidden>Zakończ obrys</button></div>
     <div class="legend">${['okap', 'kalenica', 'naroznik', 'kosz', 'krawedz_szczytowa', 'krawedz_gorna'].map(t => `<span><i style="background:${hex(t)}"></i>${({ okap: 'Okap (rynna)', kalenica: 'Kalenica', naroznik: 'Narożnik', kosz: 'Kosz', krawedz_szczytowa: 'Krawędź szczytowa', krawedz_gorna: 'Krawędź przy ścianie' })[t]}</span>`).join('')}<span><i style="background:#fff;outline:1px solid #999"></i>Ściany (ewidencja)</span></div>
     <p class="mut" style="margin:0">Ustaw celownik na środku dachu i kliknij „Zmierz 3D (LiDAR)” — aplikacja rozpozna połacie, kąty, okapy, kalenice, kosze i narożniki z państwowych danych LiDAR. Każdy budynek na działce mierzysz osobno (przesuń celownik i kliknij ponownie). Gdy budynku nie ma w danych (nowy dom) — obrysuj dach ręcznie i wpisz kąt.</p>
   </section>
   <aside style="display:grid;gap:16px">
     <div class="card"><h2>Klient</h2><label for="cn">Imię i nazwisko</label><input id="cn" value="${esc(m.client.name)}"><label for="cph">Telefon</label><input id="cph" type="tel" value="${esc(m.client.phone)}">
       <label for="nt">Notatki (pokrycie, kominy, okna dachowe…)</label><textarea id="nt">${esc(m.notes)}</textarea></div>
     <div class="card"><h2>Dach</h2><div id="roof"></div></div>
     <div class="tools"><button id="bSave">Zapisz pomiar</button><button class="sec" id="bRep">Raport / PDF</button>${id ? '<button class="sec" id="bDel">Usuń</button>' : ''}</div>
   </aside></div>`);
  bindShell();
  const $ = s => document.getElementById(s);
  ['cn', 'cph', 'nt', 'addr'].forEach(k => $(k).addEventListener('input', () => { ed.dirty = true; }));
  const collect = () => { m.client.name = $('cn').value.trim(); m.client.phone = $('cph').value.trim(); m.notes = $('nt').value; m.address = $('addr').value.trim(); if (ed.map) m.loc = Object.assign(ed.map.getCenter().toJSON(), { zoom: ed.map.getZoom() }); };
  const save = async () => { collect(); recompute(m); try { const s = await db.save(m); Object.assign(m, s); ed.dirty = false; toast('Zapisano pomiar nr ' + m.number + '.'); if (!id) { id = m.id; history.replaceState(null, '', '#pomiar-' + m.id); } return true; } catch (e) { toast(e.message, true); return false; } };
  $('bSave').onclick = save;
  $('bRep').onclick = async () => { if (await save()) location.hash = '#raport-' + m.id; };
  if ($('bDel')) $('bDel').onclick = () => {
    const b = $('bDel'); if (b.dataset.sure) { db.remove(m.id).then(() => { toast('Usunięto.'); location.hash = '#lista'; }).catch(e => toast(e.message, true)); }
    else { b.dataset.sure = 1; b.textContent = 'Na pewno usunąć?'; setTimeout(() => { b.textContent = 'Usuń'; delete b.dataset.sure; }, 4000); }
  };
  renderRoof();
  try { await loadGoogle(); } catch (e) { $('map').innerHTML = `<p style="color:#fff;padding:20px">${esc(e.message)}</p>`; ['bSolar', 'bDraw'].forEach(b => { $(b).disabled = true; }); return; }
  if (!document.getElementById('map')) return;
  const last = lsGet('pd_view', null), st = m.loc || last;
  ed.map = new google.maps.Map($('map'), { center: st ? { lat: st.lat, lng: st.lng } : { lat: 52.1, lng: 19.4 }, zoom: st ? (st.zoom || 20) : 6, mapTypeId: 'satellite', tilt: 0, rotateControl: false, streetViewControl: true, fullscreenControl: true, clickableIcons: false, gestureHandling: 'greedy', maxZoom: 22,
    mapTypeControl: true, mapTypeControlOptions: { mapTypeIds: ['geo', 'geohd', 'satellite'], style: google.maps.MapTypeControlStyle.HORIZONTAL_BAR, position: google.maps.ControlPosition.TOP_LEFT } });
  ed.map.mapTypes.set('geo', wmsType(WMS.geo, 'Geoportal'));
  ed.map.mapTypes.set('geohd', wmsType(WMS.geohd, 'Geoportal HD'));
  ed.map.setMapTypeId(lsGet('pd_maptype', 'geo'));
  ed.map.addListener('maptypeid_changed', () => lsSet('pd_maptype', ed.map.getMapTypeId()));
  ed.map.addListener('idle', () => { lsSet('pd_view', Object.assign(ed.map.getCenter().toJSON(), { zoom: ed.map.getZoom() })); });
  ed.map.addListener('click', e => { if (ed.drawing) { ed.drawing.getPath().push(e.latLng); hint(); } });
  const geocoder = new google.maps.Geocoder();
  $('sf').onsubmit = e => {
    e.preventDefault(); const q = $('addr').value.trim(); if (!q) return;
    geocoder.geocode({ address: q, region: 'pl' }, (r, s) => {
      if (s !== 'OK' || !r[0]) { toast('Nie znaleziono adresu (' + s + ').', true); return; }
      ed.map.setCenter(r[0].geometry.location); ed.map.setZoom(20); m.address = q; ed.dirty = true;
    });
  };
  $('bLidar').onclick = async () => {
    if (DEMO) { toast('Pomiar 3D wymaga logowania (uzupełnij config.js).', true); return; }
    const c = ed.map.getCenter(), b = $('bLidar'); b.disabled = true; b.textContent = 'Pobieram dane LiDAR…';
    try {
      if (profile.server) {
        b.textContent = 'Serwer 3D liczy dach… (pierwszy raz w okolicy do 1 min)';
        const r = await fetch(profile.server + '/reconstruct', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (profile.serverKey || '') }, body: JSON.stringify({ lat: c.lat(), lng: c.lng() }) });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.detail || ('Serwer 3D: błąd ' + r.status));
        const bld = fromServer(j, c, (m.roof.lidar || []).length + 1);
        m.roof.lidar = (m.roof.lidar || []).filter(o => !(o.egib && o.egib.id === bld.egib.id) || ((bld.name = o.name), false));
        m.roof.lidar.push(bld); m.roof.use = 'lidar'; m.loc = Object.assign(c.toJSON(), { zoom: ed.map.getZoom() });
        ed.dirty = true; drawShapes(); renderRoof(); toast(bld.name + ': ' + fmt(bld.totals.roofArea) + ' m² dachu, ' + bld.faces.length + ' połaci (' + j.seconds + ' s).');
        ensureParcel(ed.m.roof).finally(() => open3D(bld, { parcel: ed.m.roof.parcel && ed.m.roof.parcel.pts })); b.disabled = false; b.textContent = 'Zmierz 3D (LiDAR)'; return;
      }
      const tok = await db.token();
      const proxy = { url: C.supabaseUrl + '/functions/v1/geo', headers: { Authorization: 'Bearer ' + tok, apikey: C.supabaseKey } };
      const [cx2, cy2] = Geo2180.to2180(c.lat(), c.lng());
      const [g, blds] = await Promise.all([Geo2180.loadGrids(c.lat(), c.lng(), 35, proxy), Geo2180.fetchBuildings([Math.round(cx2) - 35, Math.round(cy2) - 35, Math.round(cx2) + 35, Math.round(cy2) + 35], proxy).catch(() => [])]);
      // budynek z ewidencji pod celownikiem (lub najbliższy w promieniu 4 m)
      let egib = blds.find(q => Geo2180.pointInPoly([cx2, cy2], q.poly));
      if (!egib) { const near = blds.map(q => [q, Geo2180.distToPoly([cx2, cy2], q.poly)]).sort((p, q) => p[1] - q[1])[0]; if (near && near[1] < 4) egib = near[0]; }
      const fpLocal = egib ? egib.poly.map(([E, N]) => [E - g.x0 - 0.5, N - g.y1 + 0.5]) : null;
      b.textContent = 'Liczę dach…'; await new Promise(r => setTimeout(r, 20));
      const res = LidarRoof.analyze({ Z: g.Z, G: g.G, W: g.W, H: g.H, cr: g.cr, cc: g.cc, footprint: fpLocal });
      if (res.error) throw new Error(res.error);
      const gz = res.comp.map(i => g.G && Number.isFinite(g.G[i]) ? g.G[i] : res.grid.ground).sort((p, q) => p - q);
      const bld = { id: uid(), lat: c.lat(), lng: c.lng(), x0: g.x0, y1: g.y1, W: g.W, H: g.H, groundZ: gz[Math.floor(gz.length / 2)],
        cells: res.comp.filter(i => res.grid.lab[i] >= 0 && res.grid.lab[i] < res.faces.length).map(i => [Math.floor(i / g.W), i % g.W, res.grid.lab[i]]),
        faces: res.faces.map(f => ({ pitch: f.pitch, az: f.az, flat: f.flat, ground: f.ground, area: f.area, cx: f.cx, cy: f.cy, zc: f.zc, pl: { a: f.pl.a, b: f.pl.b, c: f.pl.c }, poly: f.poly || null })),
        outline: res.outline || null, roofType: res.totals.roofType || 'złożony',
        lines: res.lines, facades: res.facades, totals: res.totals, name: 'Budynek ' + ((m.roof.lidar || []).length + 1) + (egib && egib.rodzajPL ? ' (' + egib.rodzajPL + ')' : ''),
        egib: egib ? { id: egib.id, rodzaj: egib.rodzajPL, wall: fpLocal } : null };
      if (egib) { const A = Math.abs(fpLocal.reduce((q, P, k) => { const Q = fpLocal[(k + 1) % fpLocal.length]; return q + P[0] * Q[1] - Q[0] * P[1]; }, 0)) / 2; bld.totals.wallFootprint = A; }
      // ten sam budynek zmierzony ponownie -> zastąp
      const key = new Set(bld.cells.map(q => (q[0] + Math.round(g.y1)) + ',' + (q[1] + Math.round(g.x0))));
      m.roof.lidar = (m.roof.lidar || []).filter(o => { if (bld.egib && o.egib) { if (o.egib.id === bld.egib.id) { bld.name = o.name; return false; } return true; } const hit = o.cells.filter(q => key.has((q[0] + Math.round(o.y1)) + ',' + (q[1] + Math.round(o.x0)))).length; if (hit > o.cells.length * 0.3) { bld.name = o.name; return false; } return true; });
      m.roof.lidar.push(bld); m.roof.use = 'lidar'; m.loc = Object.assign(c.toJSON(), { zoom: ed.map.getZoom() });
      ed.dirty = true; drawShapes(); renderRoof();
      toast(bld.name + ': ' + fmt(bld.totals.roofArea) + ' m² dachu, ' + bld.faces.length + ' połaci.');
      ensureParcel(ed.m.roof).finally(() => open3D(bld, { parcel: ed.m.roof.parcel && ed.m.roof.parcel.pts }));
    } catch (e) { toast(e.message || String(e), true); }
    b.disabled = false; b.textContent = 'Zmierz 3D (LiDAR)';
  };
  $('bSolar').onclick = async () => {
    const c = ed.map.getCenter(); $('bSolar').disabled = true; $('bSolar').textContent = 'Pobieram…';
    try {
      const d = await fetchSolar(c.lat(), c.lng());
      const segs = (d.solarPotential && d.solarPotential.roofSegmentStats) || [];
      if (!segs.length) throw new Error('Brak połaci w odpowiedzi — obrysuj dach ręcznie.');
      m.roof.segs = segs.map(s => ({ pitch: s.pitchDegrees || 0, az: s.azimuthDegrees || 0, area: (s.stats && s.stats.areaMeters2) || 0, ground: (s.stats && s.stats.groundAreaMeters2) || 0,
        bbox: s.boundingBox ? { s: s.boundingBox.sw.latitude, w: s.boundingBox.sw.longitude, n: s.boundingBox.ne.latitude, e: s.boundingBox.ne.longitude } : null }));
      m.roof.imageryDate = d.imageryDate ? (d.imageryDate.month + '.' + d.imageryDate.year) : '';
      m.roof.imageryQuality = d.imageryQuality || ''; m.roof.use = 'solar'; m.loc = Object.assign(c.toJSON(), { zoom: ed.map.getZoom() });
      ed.dirty = true; drawShapes(); renderRoof(); toast('Odczytano ' + segs.length + ' połaci. Sprawdź, czy pasują do budynku.');
    } catch (e) { toast(e.message, true); }
    $('bSolar').disabled = false; $('bSolar').textContent = 'Dane Google';
  };
  $('bDraw').onclick = () => {
    if (ed.drawing) return;
    ed.drawing = new google.maps.Polyline({ map: ed.map, strokeColor: '#ffd23f', strokeWeight: 3, clickable: false });
    ed.map.setOptions({ draggableCursor: 'crosshair' }); $('bUndo').hidden = false; $('bDone').hidden = false; $('bDraw').disabled = true; hint();
  };
  $('bUndo').onclick = () => { if (ed.drawing && ed.drawing.getPath().getLength()) { ed.drawing.getPath().pop(); hint(); } };
  $('bDone').onclick = () => {
    const path = ed.drawing.getPath().getArray().map(p => [p.lat(), p.lng()]);
    ed.drawing.setMap(null); ed.drawing = null; ed.map.setOptions({ draggableCursor: null });
    $('bUndo').hidden = true; $('bDone').hidden = true; $('bDraw').disabled = false; hint();
    if (path.length < 3) return;
    m.roof.polys.push({ path, pitch: profile.defPitch ?? 35 }); if (m.roof.use !== 'lidar') m.roof.use = 'obrys'; m.loc = Object.assign(ed.map.getCenter().toJSON(), { zoom: ed.map.getZoom() });
    ed.dirty = true; drawShapes(); renderRoof();
  };
  drawShapes(); renderRoof();
}
function hint() {
  const h = document.getElementById('hint'); if (!h) return;
  const n = ed.drawing ? ed.drawing.getPath().getLength() : 0;
  h.hidden = !ed.drawing; h.textContent = 'Stukaj w kolejne narożniki dachu (' + n + ' pkt). Minimum 3 punkty, potem „Zakończ obrys”.';
  const d = document.getElementById('bDone'); if (d) d.disabled = n < 3;
}
// etykiety długości krawędzi
let LabelOv = null;
function makeLabel(pos, text, cls) {
  if (!LabelOv) {
    LabelOv = class extends google.maps.OverlayView {
      constructor(p, t) { super(); this.p = p; this.t = t; }
      onAdd() { this.d = document.createElement('div'); this.d.className = this.cls || 'elabel'; this.d.textContent = this.t; this.getPanes().floatPane.appendChild(this.d); }
      draw() { const pt = this.getProjection().fromLatLngToDivPixel(this.p); if (pt && this.d) { this.d.style.left = pt.x + 'px'; this.d.style.top = pt.y + 'px'; } }
      onRemove() { if (this.d) this.d.remove(); }
    };
  }
  const o = new LabelOv(pos, text); o.cls = cls; o.setMap(ed.map); return o;
}
// podświetla budynek bi na mapie i w liście (null = wszystkie normalnie)
function hiBuilding(bi, fromMap) {
  if (!ed || !ed.bsh) return;
  if (fromMap && ed.hiPinned === bi) bi = null;
  ed.hiPinned = fromMap ? bi : ed.hiPinned;
  const on = m => ed.m.roof.use === 'lidar';
  ed.bsh.forEach((S, k) => { const hi = bi === k, dim = bi != null && !hi;
    S.faces.forEach(p => p.setOptions({ fillOpacity: on() ? (hi ? 0.7 : dim ? 0.15 : 0.45) : 0.12 }));
    if (S.out) S.out.setOptions({ strokeWeight: hi ? 4 : 0 }); });
  document.querySelectorAll('.lid[data-bi]').forEach(c => c.classList.toggle('hi', +c.dataset.bi === bi));
  document.querySelectorAll('.bnum').forEach((d, k) => d.classList.toggle('hi', k === bi));
  if (fromMap && bi != null) { const c = document.querySelector('.lid[data-bi="' + bi + '"]'); if (c) c.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
}
function drawShapes() {
  if (!ed || !ed.map) return;
  const m = ed.m;
  ed.rects.forEach(r => r.setMap(null)); ed.polys.forEach(p => p.setMap(null)); ed.labels.forEach(l => l.setMap(null)); (ed.elabels || []).forEach(l => l.setMap(null)); ed.elabels = [];
  ed.rects = []; ed.polys = []; ed.labels = []; ed.bsh = [];
  (m.roof.lidar || []).forEach((b, bi) => {
    const S = { faces: [], out: null }; ed.bsh.push(S);
    const ll = (x, y) => { const [la, lo] = Geo2180.from2180(b.x0 + x + 0.5, b.y1 + y - 0.5); return { lat: la, lng: lo }; };
    b.faces.forEach((f, k) => {
      if (f.poly) { const pg = new google.maps.Polygon({ map: ed.map, paths: f.poly.map(([x, y]) => ll(x, y)), strokeWeight: 0, fillColor: ['#e2231a', '#ff4d43', '#b51c15', '#ff7a70', '#cc2a20', '#ff9a92'][k % 6], fillOpacity: m.roof.use === 'lidar' ? 0.45 : 0.12, clickable: true });
        pg.addListener('click', ev => { if (ed.drawing) google.maps.event.trigger(ed.map, 'click', ev); else hiBuilding(bi, true); }); ed.rects.push(pg); S.faces.push(pg); return; }
      const paths = b.cells.filter(q => q[2] === k).map(([r, c]) => [ll(c - 0.5, -r + 0.5), ll(c + 0.5, -r + 0.5), ll(c + 0.5, -r - 0.5), ll(c - 0.5, -r - 0.5)]);
      if (paths.length) ed.rects.push(new google.maps.Polygon({ map: ed.map, paths, strokeWeight: 0, fillColor: ['#ff7a3d', '#ffb347', '#ff5e5e', '#ffd166', '#f4845f', '#f7b267'][k % 6], fillOpacity: m.roof.use === 'lidar' ? 0.35 : 0.12, clickable: false }));
    });
    if (b.egib && b.egib.wall) ed.rects.push(new google.maps.Polygon({ map: ed.map, paths: b.egib.wall.map(([x, y]) => ll(x, y)), strokeColor: '#ffffff', strokeWeight: 1.5, strokeOpacity: 0.9, fillOpacity: 0, clickable: false }));
    if (b.outline && b.outline.length) { S.out = new google.maps.Polygon({ map: ed.map, paths: b.outline.map(([x, y]) => ll(x, y)), strokeColor: '#ffffff', strokeWeight: 0, strokeOpacity: 1, fillOpacity: 0, clickable: false, zIndex: 5 }); ed.rects.push(S.out);
      const cx = b.outline.reduce((s, p) => s + p[0], 0) / b.outline.length, cy = b.outline.reduce((s, p) => s + p[1], 0) / b.outline.length; ed.labels.push(makeLabel(new google.maps.LatLng(ll(cx, cy)), String(bi + 1), 'bnum')); }
    b.lines.forEach(L => { if (L.type === 'zalamanie') return;
      ed.rects.push(new google.maps.Polyline({ map: ed.map, path: [ll(L.p0[0], L.p0[1]), ll(L.p1[0], L.p1[1])], strokeColor: '#' + (View3D.LINE_COL[L.type] || 0x333333).toString(16).padStart(6, '0'), strokeWeight: 4, strokeOpacity: m.roof.use === 'lidar' ? 1 : 0.4, clickable: false })); });
  });
  (m.roof.segs || []).forEach((s, i) => {
    if (!s.bbox) return;
    ed.rects.push(new google.maps.Rectangle({ map: ed.map, bounds: { south: s.bbox.s, west: s.bbox.w, north: s.bbox.n, east: s.bbox.e }, strokeColor: COLORS[i % 6], strokeWeight: 2, fillColor: COLORS[i % 6], fillOpacity: m.roof.use === 'solar' ? 0.15 : 0.04, strokeOpacity: m.roof.use === 'solar' ? 1 : 0.35, clickable: false }));
  });
  m.roof.polys.forEach((p, i) => {
    const col = COLORS[i % 6];
    const pg = new google.maps.Polygon({ map: ed.map, paths: p.path.map(([lat, lng]) => ({ lat, lng })), editable: true, strokeColor: col, fillColor: col, fillOpacity: 0.22, strokeWeight: 2 });
    const upd = () => { p.path = pg.getPath().getArray().map(x => [x.lat(), x.lng()]); ed.dirty = true; renderRoof(); edgeLabels(); };
    ['set_at', 'insert_at', 'remove_at'].forEach(ev => pg.getPath().addListener(ev, upd));
    ed.polys.push(pg);
  });
  edgeLabels();
}
function edgeLabels() {
  (ed.elabels || []).forEach(l => l.setMap(null)); ed.elabels = [];
  const g = google.maps.geometry.spherical;
  ed.m.roof.polys.forEach(p => {
    const pts = p.path.map(([lat, lng]) => new google.maps.LatLng(lat, lng));
    pts.forEach((a, i) => { const b = pts[(i + 1) % pts.length]; const d = g.computeDistanceBetween(a, b); if (d > 0.8) ed.elabels.push(makeLabel(g.interpolate(a, b, 0.5), fmt(d, 2) + ' m')); });
  });
}
function renderRoof() {
  const el = document.getElementById('roof'); if (!el || !ed) return;
  const m = ed.m, r = m.roof; recompute(m);
  const segs = r.segs || [], polys = r.polys || [];
  let h = '';
  if (segs.length) {
    h += `<label style="display:flex;gap:8px;align-items:center;color:var(--ink);font-weight:600"><input type="radio" name="use" value="solar" style="width:20px;min-height:20px" ${r.use === 'solar' ? 'checked' : ''}> Dane Google (${segs.length} połaci)</label>
    <p class="mut" style="margin:0 0 4px">Zdjęcie z ${esc(r.imageryDate || '?')}, jakość ${esc(r.imageryQuality || '?')}. Prostokąty na mapie pokazują orientacyjny zasięg połaci.</p>` +
      segs.map((s, i) => `<div class="row"><span><span class="sw" style="background:${COLORS[i % 6]}"></span>Połać ${i + 1} · ${fmt(s.pitch, 0)}° · ${dirName(s.az)}</span><span class="num">${fmt(s.area)} m²</span></div>`).join('') +
      `<div class="row"><b>Razem</b><b class="num">${fmt(r.solarArea)} m²</b></div>`;
  }
  if (polys.length) {
    h += `<label style="display:flex;gap:8px;align-items:center;color:var(--ink);font-weight:600;margin-top:${segs.length ? 14 : 0}px">${r.use === 'lidar' ? '<b>Dobudówki dorysowane ręcznie</b> <span class="mut" style="font-weight:400">— doliczone do budynków z LiDAR (wpisz kąt dachu)</span>' : `<input type="radio" name="use" value="obrys" style="width:20px;min-height:20px" ${r.use === 'obrys' ? 'checked' : ''}> Obrys ręczny`}</label>` +
      polys.map((p, i) => { const c = p.calc || { ground: 0, real: 0, edges: [], perim: 0 }; return `<div class="poly"><div class="h"><span><span class="sw" style="background:${COLORS[i % 6]}"></span>Obrys ${i + 1}: <b class="num">${fmt(c.real)} m²</b> <span class="mut">(rzut ${fmt(c.ground)} m²)</span></span>
        <input type="number" inputmode="decimal" min="0" max="75" data-pitch="${i}" value="${esc(p.pitch)}" aria-label="Kąt obrysu ${i + 1} w stopniach"><button data-del="${i}" aria-label="Usuń obrys ${i + 1}">✕</button></div>
        ${profile.server ? `<div class="tools" style="margin:6px 0 2px"><button class="sec" data-plid="${i}">Policz 3D z LiDAR w tym obrysie</button></div>` : ''}
        <div class="edges">Krawędzie (w rzucie): ${c.edges.map(e => fmt(e, 2)).join(' · ')} m — obwód ${fmt(c.perim, 2)} m</div></div>`; }).join('') +
      `<div class="row"><b>Razem z obrysów</b><b class="num">${fmt(r.polyArea)} m²</b></div>`;
  }
  const lid = r.lidar || [];
  if (lid.length) {
    h = `<label style="display:flex;gap:8px;align-items:center;color:var(--ink);font-weight:600"><input type="radio" name="use" value="lidar" style="width:20px;min-height:20px" ${r.use === 'lidar' ? 'checked' : ''}> Pomiar 3D z LiDAR (${lid.length} ${lid.length === 1 ? 'budynek' : 'budynki'})</label>` +
      `<div class="tools" style="margin:8px 0"><button id="bsite">Widok działki 3D</button></div><p class="mut" style="margin:0 0 6px;font-size:13px">Skan laserowy GUGiK z ${esc(((lid[0].source || '').match(/LiDAR (\d{4})/) || [])[1] || '?')} r. Czegoś brakuje (dobudowa po tym roku, ogród zimowy, szklany dach)? Kliknij „Obrysuj ręcznie” i obrysuj to na mapie — doliczy się osobno.</p>` + lid.map((b, k) => lidarSummary(b, k, true)).join('') + (segs.length || polys.length ? '<div style="height:14px"></div>' : '') + h;
  }
  if (!segs.length && !polys.length && !lid.length) h += '<p class="mut">Brak danych dachu. Ustaw celownik na dachu i kliknij „Zmierz 3D (LiDAR)” albo obrysuj dach ręcznie.</p>';
  h += totalBox(r, false);
  el.innerHTML = h;
  el.querySelectorAll('input[name=use]').forEach(x => { x.onchange = () => { r.use = x.value; ed.dirty = true; drawShapes(); renderRoof(); }; });
  el.querySelectorAll('[data-pitch]').forEach(x => { x.onchange = () => { polys[+x.dataset.pitch].pitch = Math.max(0, Math.min(75, +x.value || 0)); ed.dirty = true; renderRoof(); }; });
  el.querySelectorAll('[data-3d]').forEach(x => { x.onclick = async () => { await ensureParcel(r); open3D(lid[+x.dataset['3d']], { parcel: r.parcel && r.parcel.pts }); }; });
  const bs = el.querySelector('#bsite'); if (bs) bs.onclick = () => openSite(r);
  el.querySelectorAll('.lid[data-bi]').forEach(c => { const k = +c.dataset.bi;
    c.addEventListener('mouseenter', () => hiBuilding(k)); c.addEventListener('mouseleave', () => hiBuilding(ed.hiPinned ?? null));
    c.querySelector('.lidh').addEventListener('click', e => { if (e.target.tagName === 'INPUT') return; ed.hiPinned = ed.hiPinned === k ? null : k; hiBuilding(ed.hiPinned); }); });
  el.querySelectorAll('[data-ldel]').forEach(x => { x.onclick = () => { lid.splice(+x.dataset.ldel, 1); if (!lid.length && r.use === 'lidar') r.use = polys.length ? 'obrys' : (segs.length ? 'solar' : ''); ed.dirty = true; drawShapes(); renderRoof(); }; });
  el.querySelectorAll('[data-lname]').forEach(x => { x.onchange = () => { lid[+x.dataset.lname].name = x.value.trim() || ('Budynek ' + (+x.dataset.lname + 1)); ed.dirty = true; }; });
  el.querySelectorAll('[data-plid]').forEach(x => { x.onclick = async () => {
    const i = +x.dataset.plid, p = polys[i]; x.disabled = true; x.textContent = 'Serwer liczy dach w obrysie…';
    try {
      const cl = p.path.reduce((s, q) => [s[0] + q[0] / p.path.length, s[1] + q[1] / p.path.length], [0, 0]), c = new google.maps.LatLng(cl[0], cl[1]);
      const rs = await fetch(profile.server + '/reconstruct', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (profile.serverKey || '') }, body: JSON.stringify({ lat: cl[0], lng: cl[1], polygon: p.path }) });
      const j = await rs.json().catch(() => ({}));
      if (!rs.ok) throw new Error(j.detail || ('Serwer 3D: błąd ' + rs.status));
      const bld = fromServer(j, c, (r.lidar || []).length + 1); bld.name = 'Budynek ' + ((r.lidar || []).length + 1) + ' (obrys ręczny)';
      r.lidar = r.lidar || []; r.lidar.push(bld); polys.splice(i, 1); r.use = 'lidar'; ed.dirty = true; drawShapes(); renderRoof();
      toast(bld.name + ': ' + fmt(bld.totals.roofArea) + ' m², ' + bld.faces.length + ' połaci.');
      await ensureParcel(r); open3D(bld, { parcel: r.parcel && r.parcel.pts });
    } catch (e) { toast(e.message === 'Failed to fetch' ? 'Brak połączenia z serwerem 3D.' : e.message, true); x.disabled = false; x.textContent = 'Policz 3D z LiDAR w tym obrysie'; }
  }; });
  el.querySelectorAll('[data-del]').forEach(x => { x.onclick = () => { polys.splice(+x.dataset.del, 1); if (!polys.length && r.use === 'obrys') r.use = segs.length ? 'solar' : ''; ed.dirty = true; drawShapes(); renderRoof(); }; });
}

function totalBox(r, report) {
  const lid = r.use === 'lidar' ? (r.lidar || []).concat((r.polys || []).map((p, i) => ({ name: 'Dobudówka ' + (i + 1) + ' (obrys ręczny, ' + fmt(p.pitch, 0) + '°)', totals: { roofArea: (p.calc || {}).real || 0 } }))) : [];
  if (lid.length > 1) return `<div class="total"><div class="mut">Powierzchnia dachu (skośna, z okapem) — każdy budynek osobno</div>
    ${lid.map(b => `<div style="display:flex;justify-content:space-between;gap:10px;align-items:baseline;margin-top:6px"><span>${esc(b.name)}</span><span class="big" style="font-size:clamp(24px,5vw,32px)">${b.prec ? 'ok. ' : ''}${fmt(b.totals.roofArea)} m²</span></div>`).join('')}
    <div class="mut" style="margin-top:8px;text-align:right">razem wszystkie budynki: ${fmt(r.area)} m²</div></div>`;
  const b = lid[0];
  return `<div class="total"><div class="mut">Powierzchnia dachu (skośna${b ? ', z okapem' : ''})</div><div class="big">${b && b.prec ? 'ok. ' : ''}${fmt(r.area)} m²${b && b.prec ? ' <span style="font-size:16px;font-weight:400">±' + b.prec + '%</span>' : ''}</div>${report ? '' : '<div class="mut">Kąt przy obrysie wpisz w polu obok obrysu (0° = dach płaski). Długości krawędzi to wymiary w rzucie — okapy odpowiadają rzeczywistości.</div>'}</div>`;
}
// ----- LiDAR: podsumowanie i widok 3D -----
function fromServer(j, c, nr) {
  const E = j.roofprint.map(p => p[0]), N = j.roofprint.map(p => p[1]);
  const x0 = Math.floor(Math.min(...E)) - 5, y1 = Math.ceil(Math.max(...N)) + 5;
  const L = p => [p[0] - x0 - 0.5, p[1] - y1 + 0.5];
  const faces = j.faces.map(f => { const poly = f.poly.map(p => [...L(p), p[2]]); const cx = poly.reduce((s, p) => s + p[0], 0) / poly.length, cy = poly.reduce((s, p) => s + p[1], 0) / poly.length, zc = poly.reduce((s, p) => s + p[2], 0) / poly.length;
    return { pitch: f.pitch, az: f.az, flat: f.flat, area: f.area, ground: f.area * Math.cos(f.pitch * Math.PI / 180), cx, cy, zc, pl: { a: 0, b: 0, c: zc }, poly }; }).sort((p, q) => q.area - p.area);
  const lines = j.lines.map(l => ({ ...l, p0: L(l.p0), p1: L(l.p1) }));
  const sloped = faces.filter(f => !f.flat).length, hips = lines.some(l => l.type === 'naroznik');
  const roofType = sloped === 0 ? 'płaski' : sloped === 1 ? 'jednospadowy' : (sloped === 2 && !hips) ? 'dwuspadowy' : (sloped === 4 && hips && faces.length === 4) ? 'czterospadowy' : 'wielopołaciowy';
  const facades = j.facades.map(f => ({ ...f, hEave: j.hEave || 0 }));
  const sum = t => lines.filter(l => l.type === t).reduce((s, l) => s + l.len, 0);
  const dens = parseFloat((j.lidar && j.lidar.gestosc) || '4') || 4;
  const prec = Math.min(12, Math.round(3 + 0.4 * Math.max(0, faces.length - 2) + (dens <= 4 ? 2 : 0)));
  const chimneys = (j.chimneys || []).map(ch => ({ ...ch, ...(([x, y]) => ({ x, y }))(L([ch.x, ch.y])) }));
  return cleanBuilding({ id: uid(), lat: c.lat(), lng: c.lng(), x0, y1, W: 0, H: 0, groundZ: j.groundZ, cells: [], faces, lines, facades, roofType, chimneys, prec,
    walls3d: j.walls3d.map(W => W.map(p => [...L(p), p[2]])), outline: j.roofprint.map(L), source: 'roofer · LiDAR ' + (j.lidar.rok || '') + ' (' + (j.lidar.gestosc || '') + ')',
    name: 'Budynek ' + nr + (j.rodzaj ? ' (' + j.rodzaj + ')' : ''), egib: { id: j.id, rodzaj: j.rodzaj, wall: j.footprint.map(L) },
    totals: { roofArea: j.roofArea, footprint: j.roofprint.length ? Math.abs(j.roofprint.reduce((s, p, k) => { const q = j.roofprint[(k + 1) % j.roofprint.length]; return s + p[0] * q[1] - q[0] * p[1]; }, 0)) / 2 : 0,
      wallFootprint: j.wallArea, hEave: j.hEave || 0, hRidge: j.hRidge || 0, facadeArea: facades.reduce((s, f) => s + f.area, 0), overhang: j.overhang,
      okap: sum('okap'), kalenica: sum('kalenica'), kosz: sum('kosz'), naroznik: sum('naroznik'), szczyt: sum('krawedz_szczytowa') } });
}
const LINE_PL = { okap: 'Okapy', kalenica: 'Kalenice', kosz: 'Kosze', naroznik: 'Narożniki', krawedz_szczytowa: 'Krawędzie szczytowe', krawedz_gorna: 'Krawędzie górne (przy ścianie)', krawedz_plaska: 'Krawędzie dachu płaskiego', zalamanie: 'Załamania / uskoki' };
const LINE_ORDER = ['okap', 'kalenica', 'kosz', 'naroznik', 'krawedz_szczytowa', 'krawedz_gorna', 'krawedz_plaska'];
const hex = t => '#' + (View3D.LINE_COL[t] || 0x333333).toString(16).padStart(6, '0');
function lineSums(b) { return LINE_ORDER.map(t => { const L = b.lines.filter(l => l.type === t); return { t, n: L.length, len: L.reduce((s, l) => s + l.len, 0) }; }).filter(x => x.n); }
function lidarSummary(b, k, editable) {
  const T = b.totals;
  return `<div class="lid"${editable ? ` data-bi="${k}"` : ''}>
    <div class="lidh">${editable ? `<span class="bnum inl">${k + 1}</span><input data-lname="${k}" value="${esc(b.name)}" aria-label="Nazwa budynku">` : `<b>${esc(b.name)}</b>`}<b class="num">${b.prec ? 'ok. ' : ''}${fmt(T.roofArea)} m²${b.prec ? ' <span class="mut" style="font-weight:400">(±' + b.prec + '%)</span>' : ''}</b></div>
    ${editable ? `<div class="tools" style="margin:6px 0"><button class="sec" data-3d="${k}">Widok 3D</button><button class="sec" data-ldel="${k}">Usuń</button></div>` : ''}
    <table class="mini"><thead><tr><th>Połać</th><th class="num">Kąt</th><th>Kier.</th><th class="num">m²</th></tr></thead><tbody>${b.faces.map((f, i) => `<tr><td>${i + 1}</td><td class="num">${f.flat ? 'płaski' : fmt(f.pitch, 0) + '°'}</td><td>${f.flat ? '—' : dirName(f.az)}</td><td class="num">${fmt(f.area)}</td></tr>`).join('')}</tbody></table>
    ${T.wallFootprint ? `<table class="mini"><thead><tr><th>Dach a budynek (ewidencja)</th><th class="num">wartość</th></tr></thead><tbody>
      <tr><td>Wysięg okapu poza ściany (średnio)</td><td class="num">${b.egib && /LiDAR/.test(b.egib.rodzaj || '') ? '— (brak ścian w ewidencji)' : 'ok. ' + fmt(T.overhang || 0, 2) + ' m'}</td></tr>
      <tr><td>Rzut dachu (z okapem)</td><td class="num">${fmt(T.footprint, 1)} m²</td></tr>
      <tr><td>Powierzchnia zabudowy — ściany (ewidencja)</td><td class="num">${fmt(T.wallFootprint, 1)} m²</td></tr>
      <tr><td>Okapy w rzucie (różnica)</td><td class="num">${fmt(Math.max(0, T.footprint - T.wallFootprint), 1)} m²</td></tr></tbody></table>` : ''}
    <table class="mini"><thead><tr><th>Linie dachu</th><th class="num">szt.</th><th class="num">m</th></tr></thead><tbody>${lineSums(b).map(x => `<tr><td><span class="sw" style="background:${hex(x.t)}"></span>${LINE_PL[x.t]}</td><td class="num">${x.n}</td><td class="num">${fmt(x.len, 2)}</td></tr>`).join('')}</tbody></table>
    ${(() => { const G = View3D.gutters(b); return G.length ? `<table class="mini"><thead><tr><th>Rynny i odwodnienie</th><th class="num">ilość</th></tr></thead><tbody>
      <tr><td>Rynny (${G.runs.length} ${G.runs.length === 1 ? 'ciąg' : 'ciągi'})</td><td class="num">${fmt(G.length, 1)} m</td></tr>
      <tr><td>Rury spustowe</td><td class="num">${G.pipesN} szt. · ${fmt(G.pipeLen, 1)} m</td></tr>
      <tr><td>Narożniki rynien</td><td class="num">${G.corners} szt.</td></tr><tr><td>Denka (zakończenia)</td><td class="num">${G.endsN} szt.</td></tr>
      <tr><td>Haki rynnowe (co ok. 60 cm)</td><td class="num">${G.hooks} szt.</td></tr></tbody></table>` : ''; })()}
    ${(b.chimneys || []).length ? `<table class="mini"><thead><tr><th>Kominy / elementy nad dachem</th><th class="num">wymiar</th><th class="num">wys. nad połacią</th></tr></thead><tbody>${b.chimneys.map((c, i) => `<tr><td>Komin ${i + 1}</td><td class="num">${fmt(c.w, 1)} × ${fmt(c.d, 1)} m</td><td class="num">${fmt(c.h, 1)} m</td></tr>`).join('')}</tbody></table>` : ''}
    <table class="mini"><thead><tr><th>Elewacja</th><th class="num">dł. m</th><th class="num">wys. okapu</th><th class="num">m² brutto</th><th class="num">rusztowanie m²</th></tr></thead><tbody>${b.facades.map(f => `<tr><td>${esc(f.side)}</td><td class="num">${fmt(f.len, 1)}</td><td class="num">${fmt(f.hEave, 1)} m</td><td class="num">${fmt(f.area)}</td><td class="num">${fmt((f.len + 1.5) * ((f.hEave || 0) + 1))}</td></tr>`).join('')}</tbody></table>
    <p class="mut" style="margin:4px 0 0;font-size:12px">Rusztowanie orientacyjnie: (długość ściany + 1,5 m) × (wysokość okapu + 1 m). Kominy wykryte z chmury punktów — małe elementy mogą zostać pominięte.</p>
    <p class="mut" style="margin:6px 0 0">Dach ${esc(b.roofType || 'złożony')} · rzut dachu ${fmt(T.footprint, 0)} m²${T.wallFootprint ? ' · pow. zabudowy (ewidencja) ' + fmt(T.wallFootprint, 0) + ' m²' : ''} · okap ok. ${fmt(T.hEave, 1)} m · kalenica ok. ${fmt(T.hRidge, 1)} m nad terenem · elewacje razem ${fmt(T.facadeArea, 0)} m²${T.overhang ? ' · okap ok. ' + fmt(T.overhang, 2) + ' m' : ''}${b.source ? '<br>Źródło: ' + esc(b.source) : ''}</p>
  </div>`;
}
let v3 = null;
// obrys działki z ULDK (GUGiK) dla punktu
async function fetchParcel(lat, lng) {
  const [x, y] = Geo2180.to2180(lat, lng);
  const t = await (await fetch('https://uldk.gugik.gov.pl/?request=GetParcelByXY&xy=' + x.toFixed(2) + ',' + y.toFixed(2) + ',2180&result=geom_wkt,teryt&srid=2180')).text();
  if (t.trim()[0] !== '0') return null;
  const m = t.match(/\(\(([^()]+)\)/); if (!m) return null;
  const pts = m[1].split(',').map(s => s.trim().split(/\s+/).map(Number)).filter(p => p.length >= 2 && isFinite(p[0]));
  if (pts.length > 1 && pts[0][0] === pts[pts.length - 1][0] && pts[0][1] === pts[pts.length - 1][1]) pts.pop();
  if (!Geo2180.pointInPoly([x, y], pts)) return null;
  return { pts, id: (t.split('|')[1] || '').trim() };
}
async function ensureParcel(r) {
  const lid = (r.lidar || []).filter(b => b.faces && b.faces.length); if (!lid.length || r.parcel !== undefined) return;
  try { r.parcel = await fetchParcel(lid[0].lat, lid[0].lng); if (ed) ed.dirty = true; } catch (e) { r.parcel = null; }
}
async function openSite(r) {
  const lid = (r.lidar || []).filter(b => b.faces && b.faces.length); if (!lid.length) return;
  await ensureParcel(r);
  await open3D(lid, { parcel: r.parcel && r.parcel.pts, r });
}
async function open3D(b, o = {}) {
  if (!b || (Array.isArray(b) && !b.length)) return;
  const site = Array.isArray(b);
  let dlg = document.getElementById('dlg3d');
  if (!dlg) { dlg = document.createElement('div'); dlg.id = 'dlg3d'; dlg.innerHTML = '<div class="d3box"><div class="d3top"><b id="d3t"></b><span class="mut">Przeciągnij, aby obrócić · kółko / dwa palce: przybliż</span><button class="sec" id="d3x">Zamknij</button></div><div id="d3v"></div><div class="d3leg"></div></div>'; document.body.appendChild(dlg);
    dlg.querySelector('#d3x').onclick = () => { if (v3) { try { const im = v3.snapshot(); if (dlg._site) dlg._site.siteImg = im; else dlg._b.img = im; } catch (e) {} v3.dispose(); v3 = null; } dlg.hidden = true; }; }
  dlg._b = b; dlg._site = site ? o.r : null; dlg.hidden = false;
  const hint = (matchMedia('(hover: hover)').matches ? 'Najedź na połać, kliknij — szczegóły' : 'Dotknij połaci — szczegóły') + ' · przeciągnij: obrót · dwa palce: przybliż';
  dlg.querySelector('.d3top .mut').textContent = hint;
  if (site) {
    const tot = b.reduce((s, x) => s + x.totals.roofArea, 0);
    dlg.querySelector('#d3t').textContent = 'Działka' + (o.r && o.r.parcel && o.r.parcel.id ? ' ' + o.r.parcel.id.split('.').pop() : '') + ' — ' + b.map(x => x.name.replace(/\s*\(.*\)$/, '') + ': ' + fmt(x.totals.roofArea, 0) + ' m²').join(' · ');
    dlg.querySelector('.d3leg').innerHTML = `<span><span class="sw" style="background:#74a556;border:2px solid #fff;box-shadow:0 0 0 1px #5f8f45"></span>${o.parcel ? 'Granica działki (ewidencja GUGiK)' : 'Brak obrysu działki w ewidencji'}</span><span class="mut">razem dachy: ${fmt(tot, 0)} m²</span>` +
      `<label style="margin:0 0 0 auto;display:flex;gap:6px;align-items:center;color:var(--ink)"><input type="checkbox" id="d3ln" style="width:18px;min-height:18px"> Wymiary linii</label>`;
  } else {
    dlg.querySelector('#d3t').textContent = b.name + ' — ' + (b.prec ? 'ok. ' : '') + fmt(b.totals.roofArea) + ' m² dachu' + (b.prec ? ' (±' + b.prec + '%)' : '');
    const G = View3D.gutters(b);
    dlg.querySelector('.d3leg').innerHTML = lineSums(b).map(x => `<span><span class="sw" style="background:${hex(x.t)}"></span>${LINE_PL[x.t]} ${fmt(x.len, 1)} m</span>`).join('') +
      (G.length ? `<span><span class="sw" style="background:#3a3a3a"></span>Rynny ${fmt(G.length, 1)} m · ${G.pipesN} rur spustowych</span><span><span class="sw" style="background:#1c64d1;height:3px"></span>Kierunek spływu wody</span>` : '') +
      `<label style="margin:0 0 0 auto;display:flex;gap:6px;align-items:center;color:var(--ink)"><input type="checkbox" id="d3ln" checked style="width:18px;min-height:18px"> Wymiary linii</label>`;
  }
  dlg.querySelector('#d3ln').onchange = e => { dlg.querySelector('#d3v').classList.toggle('noln', !e.target.checked); };
  try { if (v3) v3.dispose(); v3 = await View3D.show(dlg.querySelector('#d3v'), b, { parcel: o.parcel }); setTimeout(() => { try { const im = v3.snapshot(); if (site) o.r.siteImg = im; else b.img = im; if (ed) ed.dirty = true; } catch (e) {} }, 400); }
  catch (e) { dlg.querySelector('#d3v').innerHTML = '<p style="padding:20px">' + esc(e.message) + '</p>'; }
}

// ----- raport -----
// zdjęcie z Geoportalu + rysunek dachu (SVG) z długościami krawędzi
function reportFigure(m) {
  const shapes = [];
  const lidLines = [];
  if (m.roof.use === 'lidar') (m.roof.lidar || []).forEach(b => b.lines.forEach(L => { if (L.type === 'zalamanie') return;
    const ll = (x, y) => Geo2180.from2180(b.x0 + x + 0.5, b.y1 + y - 0.5); lidLines.push({ t: L.type, p: [ll(L.p0[0], L.p0[1]), ll(L.p1[0], L.p1[1])] }); }));
  if (m.roof.use === 'obrys') m.roof.polys.forEach(p => shapes.push({ pts: p.path, edges: true }));
  else (m.roof.segs || []).forEach(s => { if (s.bbox) { const b = s.bbox; shapes.push({ pts: [[b.s, b.w], [b.s, b.e], [b.n, b.e], [b.n, b.w]], edges: false }); } });
  const all = shapes.flatMap(s => s.pts).concat(lidLines.flatMap(l => l.p));
  if (!all.length && m.loc) all.push([m.loc.lat, m.loc.lng]);
  if (!all.length) return '';
  const P = all.map(([a, b]) => merc(a, b));
  const xs = P.map(p => p[0]), ys = P.map(p => p[1]);
  const W = 1280, H = 760, cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2;
  let w = Math.max(Math.max(...xs) - Math.min(...xs), 12) * 1.35 + 8, h = Math.max(Math.max(...ys) - Math.min(...ys), 12) * 1.35 + 8;
  if (w / h < W / H) w = h * W / H; else h = w * H / W;
  const b = [cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2];
  const sx = x => ((x - b[0]) / w * W).toFixed(1), sy = y => ((b[3] - y) / h * H).toFixed(1);
  let svg = '';
  shapes.forEach((s, i) => {
    const col = COLORS[i % 6], q = s.pts.map(([a, c]) => merc(a, c));
    svg += `<polygon points="${q.map(p => sx(p[0]) + ',' + sy(p[1])).join(' ')}" fill="${col}33" stroke="${col}" stroke-width="4"/>`;
    if (s.edges && window.google && google.maps && google.maps.geometry) {
      const g = google.maps.geometry.spherical;
      s.pts.forEach((p1, j) => {
        const p2 = s.pts[(j + 1) % s.pts.length];
        const d = g.computeDistanceBetween(new google.maps.LatLng(p1[0], p1[1]), new google.maps.LatLng(p2[0], p2[1]));
        if (d < 0.8) return;
        const a = q[j], c = q[(j + 1) % q.length], tx = sx((a[0] + c[0]) / 2), ty = sy((a[1] + c[1]) / 2), t = fmt(d, 2) + ' m';
        svg += `<rect x="${tx - t.length * 7.5}" y="${ty - 16}" width="${t.length * 15}" height="30" rx="6" fill="#000000bb"/><text x="${tx}" y="${+ty + 7}" text-anchor="middle" font-size="22" font-weight="700" fill="#fff" font-family="Figtree,sans-serif">${esc(t)}</text>`;
      });
    }
  });
  lidLines.forEach(l => { const a = merc(...l.p[0]), c = merc(...l.p[1]); svg += `<line x1="${sx(a[0])}" y1="${sy(a[1])}" x2="${sx(c[0])}" y2="${sy(c[1])}" stroke="${hex(l.t)}" stroke-width="6" stroke-linecap="round"/>`; });
  return `<figure class="fig2"><img src="${esc(wmsUrl(WMS.geo, b, W, H))}" alt="Ortofotomapa z zaznaczonym dachem" onerror="this.parentNode.remove()"><svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">${svg}</svg></figure><p class="mut" style="margin:-6px 0 8px;font-size:12px">Podkład: ortofotomapa © GUGiK (geoportal.gov.pl)</p>`;
}
async function viewReport(id) {
  let m; try { m = await db.get(id); } catch (e) { toast(e.message, true); }
  if (!m) { location.hash = '#lista'; return; }
  m.roof = Object.assign(newMeasurement().roof, m.roof || {});
  try { await loadGoogle(); recompute(m); } catch (e) {}
  const r = m.roof, src = r.use === 'lidar' ? 'pomiar 3D z danych LiDAR GUGiK (numeryczny model pokrycia terenu)' : r.use === 'solar' ? 'dane Google Solar API (zdjęcie z ' + (r.imageryDate || '?') + ')' : r.use === 'obrys' ? 'obrys na zdjęciu lotniczym/satelitarnym' : '—';
  const fig = reportFigure(m);
  let rows = '';
  const addHtml = r.use === 'lidar' && (r.polys || []).length ? `<section class="lidrep"><b>Dobudówki dorysowane ręcznie</b><table class="mini"><thead><tr><th>Element</th><th class="num">Kąt</th><th class="num">Rzut</th><th class="num">Powierzchnia</th></tr></thead><tbody>${r.polys.map((p, i) => `<tr><td>Dobudówka ${i + 1}<br><span class="mut">krawędzie: ${((p.calc || {}).edges || []).map(e => fmt(e, 2)).join(' · ')} m</span></td><td class="num">${fmt(p.pitch, 0)}°</td><td class="num">${fmt((p.calc || {}).ground)} m²</td><td class="num">${fmt((p.calc || {}).real)} m²</td></tr>`).join('')}</tbody></table></section>` : '';
  const lidHtml = r.use === 'lidar' ? ((r.siteImg && (r.lidar || []).length > 1) ? `<section class="lidrep"><b>Widok działki</b><img src="${r.siteImg}" alt="Widok działki 3D" style="width:100%;border-radius:6px;border:1px solid var(--line);margin-top:6px"></section>` : '') + (r.lidar || []).map((b, k) => `<section class="lidrep">${b.img ? `<img src="${b.img}" alt="Model 3D: ${esc(b.name)}" style="width:100%;border-radius:6px;border:1px solid var(--line)">` : ''}${lidarSummary(b, k, false)}</section>`).join('') : '';
  if (r.use === 'solar') rows = r.segs.map((s, i) => `<tr><td>Połać ${i + 1}</td><td class="num">${fmt(s.pitch, 0)}°</td><td>${dirName(s.az)}</td><td class="num">${fmt(s.ground)} m²</td><td class="num">${fmt(s.area)} m²</td></tr>`).join('');
  else if (r.use === 'obrys') rows = r.polys.map((p, i) => { const c = p.calc || {}; return `<tr><td>Obrys ${i + 1}<br><span class="mut">krawędzie: ${(c.edges || []).map(e => fmt(e, 2)).join(' · ')} m</span></td><td class="num">${fmt(p.pitch, 0)}°</td><td>—</td><td class="num">${fmt(c.ground)} m²</td><td class="num">${fmt(c.real)} m²</td></tr>`; }).join('');
  app.innerHTML = shell(`<div class="bar noprint"><button id="pdf">Pobierz PDF</button><button class="sec" id="pr">Drukuj</button><a class="btn sec" href="#pomiar-${esc(m.id)}">Wróć do pomiaru</a></div>
   <article class="sheet">
    <div style="display:flex;justify-content:space-between;gap:16px;flex-wrap:wrap"><div><h1>Raport pomiaru dachu nr ${esc(m.number)}</h1><div class="mut">${esc(dateStr(m.updated_at || m.created_at))}</div></div><div style="text-align:right"><img src="https://www.dachkowalscy.pl/images/logo.svg" alt="" style="height:38px;display:block;margin:0 0 4px auto" onerror="this.remove()"><b>${esc(profile.firm || '')}</b><br><span class="mut">${esc(profile.contact || '')}</span></div></div>
    <div class="row" style="margin-top:14px"><span class="mut">Klient</span><span>${esc(m.client?.name || '—')}${m.client?.phone ? ' · ' + esc(m.client.phone) : ''}</span></div>
    <div class="row"><span class="mut">Adres</span><span>${esc(m.address || '—')}</span></div>
    <div class="row"><span class="mut">Źródło pomiaru</span><span>${esc(src)}</span></div>
    ${fig}
    ${lidHtml ? lidHtml + addHtml : `<table style="margin-top:8px"><thead><tr><th>Element</th><th class="num">Kąt</th><th>Kierunek</th><th class="num">Rzut</th><th class="num">Powierzchnia</th></tr></thead><tbody style="cursor:default">${rows || '<tr><td colspan="5" class="mut">Brak danych</td></tr>'}</tbody></table>`}
    ${totalBox(r, true)}
    ${m.notes ? `<h3 style="margin:18px 0 4px;font-size:16px">Notatki</h3><p style="white-space:pre-wrap;margin:0">${esc(m.notes)}</p>` : ''}
    <p class="mut" style="margin-top:20px">Pomiar zdalny, orientacyjny — na podstawie zdjęć lotniczych/satelitarnych. Przed zamówieniem materiału na wymiar zalecana weryfikacja na miejscu.</p>
   </article>`);
  bindShell();
  document.getElementById('pr').onclick = () => window.print();
  document.getElementById('pdf').onclick = async () => {
    const btn = document.getElementById('pdf'); btn.disabled = true; btn.textContent = 'Tworzę PDF…';
    try {
      if (!window.html2pdf) await new Promise((res, rej) => { const s = document.createElement('script'); s.src = 'https://cdnjs.cloudflare.com/ajax/libs/html2pdf.js/0.10.1/html2pdf.bundle.min.js'; s.onload = res; s.onerror = () => rej(new Error('Nie udało się wczytać generatora PDF.')); document.head.appendChild(s); });
      const name = ('Pomiar_dachu_' + m.number + '_' + (m.client?.name || m.address || '')).replace(/[^\p{L}\p{N}_-]+/gu, '_').slice(0, 80) + '.pdf';
      await window.html2pdf().set({ margin: [10, 10, 12, 10], filename: name, image: { type: 'jpeg', quality: 0.92 }, html2canvas: { scale: 2, useCORS: true, backgroundColor: '#ffffff' },
        jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' }, pagebreak: { mode: ['css', 'legacy'], avoid: ['.lidrep', 'table', '.fig2', '.total'] } }).from(document.querySelector('.sheet')).save();
    } catch (e) { toast(e.message || 'Błąd tworzenia PDF.', true); }
    btn.disabled = false; btn.textContent = 'Pobierz PDF';
  };
}

// ---------- routing ----------
async function route() {
  if (ed && ed.drawing) { ed.drawing.setMap(null); }
  ed = null;
  if (!DEMO) {
    let u = null; try { u = await db.user(); } catch (e) {}
    if (!u) { viewLogin(); return; }
  }
  try { profile = await db.profile(); } catch (e) { profile = {}; }
  const h = location.hash.slice(1);
  if (h === 'nowy') return viewEditor(null);
  if (h.startsWith('pomiar-')) return viewEditor(h.slice(7));
  if (h.startsWith('raport-')) return viewReport(h.slice(7));
  if (h === 'ustawienia') return viewSettings();
  return viewList();
}
window.addEventListener('hashchange', () => {
  if (ed && ed.dirty && !location.hash.startsWith('#raport-') && !confirmLeave()) return;
  route();
});
function confirmLeave() { return true; }
window.addEventListener('beforeunload', e => { if (ed && ed.dirty) { e.preventDefault(); e.returnValue = ''; } });
route();
})();
