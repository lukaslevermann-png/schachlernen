/* Schachlernen – analysiert Chess.com-Partien und erstellt Training. Alles läuft im Browser. */
{
'use strict';
const API = 'https://api.chess.com/pub/player/';
const SF_URL = 'https://cdnjs.cloudflare.com/ajax/libs/stockfish.js/10.0.2/stockfish.js';
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const pct = x => x == null || isNaN(x) ? '–' : Math.round(x * 100) + ' %';
let onStore = () => {};
const store = {
  get(k, d) { try { const v = localStorage.getItem('sl:' + k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('sl:' + k, JSON.stringify(v)); onStore(k); return true; } catch { return false; } },
  del(k) { try { localStorage.removeItem('sl:' + k); } catch {} }
};
const DRAWS = new Set(['agreed','repetition','stalemate','insufficient','50move','timevsinsufficient']);
const TC = {bullet:'Bullet', blitz:'Blitz', rapid:'Rapid', daily:'Täglich'};
const HOW = {checkmated:'Schachmatt', resigned:'Aufgegeben', timeout:'Zeit überschritten', abandoned:'Partie verlassen', lose:'Verloren', agreed:'Remis vereinbart', repetition:'Stellungswiederholung', stalemate:'Patt', insufficient:'Ungenügendes Material', '50move':'50-Züge-Regel', timevsinsufficient:'Zeit vs. ungenügendes Material'};
const COLOR = {w:'Weiß', b:'Schwarz'};
const TABS = ['uebersicht','schwaechen','training','fortschritt'];

/* ---------- state ---------- */
const S = { user:null, prof:null, stats:null, games:[], months:6, tc:'all', loading:null, error:null };
const SC = { running:false, cancel:false, msg:'', frac:0, data:null };   // engine scan
const PZ = { src:'mine', list:[], idx:0, ch:null, line:[], step:0, orient:'w', sel:null, last:null, status:'', cls:'', done:false, daily:null };

/* ---------- Chess.com ---------- */
async function getJSON(url, retry = 1) {
  let r;
  try { r = await fetch(url, {headers:{Accept:'application/json'}}); }
  catch { throw new Error('Chess.com ist gerade nicht erreichbar. Prüfe deine Internetverbindung.'); }
  if (r.status === 404) throw new Error('notfound');
  if (r.status === 429 && retry) { await new Promise(x => setTimeout(x, 2500)); return getJSON(url, 0); }
  if (!r.ok) throw new Error('Chess.com antwortet mit Fehler ' + r.status + '.');
  return r.json();
}
function parseMoves(pgn) {
  const i = pgn.lastIndexOf(']\n');
  let body = i >= 0 ? pgn.slice(i + 2) : pgn;
  const clk = [];
  body.replace(/\[%clk (\d+):(\d+):(\d+(?:\.\d+)?)\]/g, (_, h, m, s) => { clk.push(+h * 3600 + +m * 60 + Math.round(+s)); return ''; });
  body = body.replace(/\{[^}]*\}/g, ' ').replace(/\([^)]*\)/g, ' ').replace(/\d+\.(\.\.)?/g, ' ').replace(/\$\d+/g, ' ');
  const moves = body.split(/\s+/).filter(t => t && !/^(1-0|0-1|1\/2-1\/2|\*)$/.test(t));
  return { moves, clk };
}
function parseTC(tc) {
  if (!tc || tc.includes('/')) return [0, 0];
  const [b, i] = tc.split('+'); return [+b || 0, +i || 0];
}
const KEYW = new Set(['Opening','Defense','Game','Gambit','Attack','System','Countergambit']);
function opening(url) {
  let seg = '';
  try { seg = decodeURIComponent((url.split('/openings/')[1] || '').split('?')[0]); } catch {}
  const words = [];
  for (const w of seg.split('-')) { if (!w || /^\d/.test(w)) break; words.push(w); }
  if (!words.length) return { f:'Unbekannt', v:'Unbekannt', s:'' };
  let k = words.findIndex(w => KEYW.has(w));
  const fam = words.slice(0, k >= 0 ? k + 1 : Math.min(3, words.length));
  const nice = a => a.join(' ').replace(/\b(King|Queen|Bishop|Alekhine|Petrov|Bird|Owen|Larsen|Philidor)s\b/g, "$1's");
  return { f:nice(fam), v:nice(words), s:fam.join('-') };
}
function compact(g, u) {
  if (g.rules !== 'chess' || !g.pgn || !g.white || !g.black) return null;
  const white = String(g.white.username).toLowerCase() === u;
  const me = white ? g.white : g.black, op = white ? g.black : g.white;
  const r = me.result === 'win' ? 'W' : DRAWS.has(me.result) ? 'D' : 'L';
  const [b, inc] = parseTC(g.time_control);
  const { moves, clk } = parseMoves(g.pgn);
  const o = opening(g.eco || '');
  return { u:g.url, t:g.end_time, tc:g.time_class, c:white ? 'w' : 'b', r, h:r === 'W' ? op.result : me.result,
    mr:me.rating, or:op.rating, on:op.username, of:o.f, ov:o.v, os:o.s, p:moves.length, m:moves.join(' '),
    k:g.time_class === 'daily' ? [] : clk.filter((_, i) => (i % 2 === 0) === white), b, i:inc };
}
const normUser = raw => String(raw ?? '').normalize('NFKC').replace(/[​-‍⁠﻿\s]/g, '').replace(/^.*chess\.com\/(?:member|players?|profile)\//i, '').replace(/[/?#].*$/, '').replace(/^@/, '').replace(/[‐-―−]/g, '-').toLowerCase();
async function connect(name, months, force) {
  const u = normUser(name);
  if (!u || u.length > 50) { S.error = 'Bitte gib deinen Chess.com-Benutzernamen ein.'; return render(); }
  S.error = null; S.loading = 'Profil wird geladen …'; render();
  try {
    const prof = await getJSON(API + u);
    const stats = await getJSON(API + u + '/stats').catch(() => null);
    const arch = (await getJSON(API + u + '/games/archives')).archives || [];
    const urls = arch.slice(-months);
    const now = new Date();
    const cur = now.getFullYear() + '/' + String(now.getMonth() + 1).padStart(2, '0');
    const games = [];
    for (let i = 0; i < urls.length; i++) {
      const key = urls[i].slice(-7);
      const cached = !force && key !== cur ? store.get('m:' + u + ':' + key, null) : null;
      if (cached) { games.push(...cached); continue; }
      S.loading = `Partien werden geladen: Monat ${i + 1} von ${urls.length} (${key.replace('/', '-')})`; render();
      const d = await getJSON(urls[i]);
      const cg = (d.games || []).map(g => compact(g, u)).filter(Boolean);
      if (key !== cur) store.set('m:' + u + ':' + key, cg);
      games.push(...cg);
    }
    games.sort((a, b) => a.t - b.t);
    Object.assign(S, { user:u, prof:{ name:prof.username || u, url:prof.url }, stats, games, months, loading:null });
    if (S.tc !== 'all' && !games.some(g => g.tc === S.tc)) S.tc = 'all';
    store.set('user', { u, months, tc:S.tc });
    SC.data = store.get('scan:' + u, null);
    if (!location.hash) location.hash = 'uebersicht';
  } catch (e) {
    S.loading = null;
    S.error = e.message === 'notfound' ? `Kein Chess.com-Konto mit dem Namen „${u}“ gefunden.` : e.message;
  }
  render();
}

/* ---------- analysis ---------- */
const pts = g => g.r === 'W' ? 1 : g.r === 'D' ? .5 : 0;
const score = a => a.length ? a.reduce((s, g) => s + pts(g), 0) / a.length : null;
const expct = g => 1 / (1 + 10 ** ((g.or - g.mr) / 400));
const games = () => S.tc === 'all' ? S.games : S.games.filter(g => g.tc === S.tc);
function lowClock(g) { const last = g.k[g.k.length - 1]; return last != null && last < Math.max(g.b * .1, 10); }

function analyze(G) {
  const A = { n:G.length, s:score(G) };
  const L = G.filter(g => g.r === 'L');
  A.w = G.filter(g => g.r === 'W').length; A.d = G.filter(g => g.r === 'D').length; A.l = L.length;
  for (const c of ['w','b']) { const a = G.filter(g => g.c === c); A['n' + c] = a.length; A['s' + c] = score(a); }
  const om = new Map();
  for (const g of G) {
    const k = g.c + '|' + g.of;
    if (!om.has(k)) om.set(k, { c:g.c, name:g.of, slug:g.os, list:[], vars:{} });
    const e = om.get(k); e.list.push(g); e.vars[g.ov] = (e.vars[g.ov] || 0) + 1;
  }
  A.open = [...om.values()].map(e => ({ c:e.c, name:e.name, slug:e.slug, n:e.list.length, s:score(e.list),
    w:e.list.filter(g => g.r === 'W').length, d:e.list.filter(g => g.r === 'D').length, l:e.list.filter(g => g.r === 'L').length,
    top:Object.entries(e.vars).sort((a, b) => b[1] - a[1])[0][0] })).sort((a, b) => b.n - a.n);
  A.how = {}; for (const g of L) A.how[g.h] = (A.how[g.h] || 0) + 1;
  A.timeout = L.length ? L.filter(g => g.h === 'timeout').length / L.length : 0;
  const CL = L.filter(g => g.k.length > 3 && g.b > 0);
  A.lowLoss = CL.length >= 5 ? CL.filter(lowClock).length / CL.length : 0;
  const CO = G.filter(g => g.k.length >= 10 && g.b > 0);
  A.openUse = CO.length >= 8 ? CO.reduce((s, g) => s + Math.max(0, g.b + 10 * g.i - g.k[9]) / g.b, 0) / CO.length : null;
  A.phase = { op:L.filter(g => g.p <= 30).length, mid:L.filter(g => g.p > 30 && g.p <= 80).length, end:L.filter(g => g.p > 80).length };
  A.short = L.length ? L.filter(g => g.p <= 50).length / L.length : 0;
  const all = S.games, aL = [], aW = [];
  for (let i = 1; i < all.length; i++) {
    if (S.tc !== 'all' && all[i].tc !== S.tc) continue;
    if (all[i].t - all[i - 1].t > 3600) continue;
    if (all[i - 1].r === 'L') aL.push(all[i]); else if (all[i - 1].r === 'W') aW.push(all[i]);
  }
  A.tilt = { sL:score(aL), nL:aL.length, sW:score(aW), nW:aW.length };
  const opp = [['Schwächer (−100 und mehr)', g => g.or < g.mr - 100], ['Ähnlich stark (±100)', g => Math.abs(g.or - g.mr) <= 100], ['Stärker (+100 und mehr)', g => g.or > g.mr + 100]];
  A.opp = opp.map(([label, f]) => { const a = G.filter(f); return { label, n:a.length, s:score(a), e:a.length ? a.reduce((s, g) => s + expct(g), 0) / a.length : null }; });
  const hrs = [['morgens (6–12 Uhr)', 6, 12], ['nachmittags (12–18 Uhr)', 12, 18], ['abends (18–23 Uhr)', 18, 23], ['nachts (23–6 Uhr)', 23, 30]];
  A.hours = hrs.map(([label, a, b]) => { const x = G.filter(g => { let h = new Date(g.t * 1000).getHours(); if (h < 6) h += 24; return h >= a && h < b; }); return { label, n:x.length, s:score(x) }; });
  return A;
}

function weaknesses(A) {
  const W = [], s = A.s ?? .5;
  if (A.l >= 5 && (A.timeout >= .15 || A.lowLoss >= .3)) W.push({ id:'zeit', title:'Zeitmanagement',
    sev:Math.min(95, Math.round(100 * Math.max(A.timeout * 1.6, A.lowLoss * 1.2))),
    fact:`${pct(A.timeout)} deiner Niederlagen endeten durch Zeitüberschreitung; in ${pct(A.lowLoss)} hattest du am Ende weniger als 10 % deiner Bedenkzeit.` + (A.openUse > .2 ? ` In den ersten 10 Zügen verbrauchst du im Schnitt ${pct(A.openUse)} deiner Zeit.` : ''),
    tips:['Lerne deine Eröffnungen so gut, dass die ersten 8–10 Züge fast keine Zeit kosten.', 'Faustregel: Nach Zug 20 sollten noch mindestens 50 % der Zeit übrig sein.', 'Wenn die Zeit knapp wird: einfache, sichere Züge statt der perfekten Lösung.', 'Spiele vorübergehend längere Partien (15+10), um ruhiger zu rechnen.'],
    plan:['2 Rapid-Partien (15+10) – Ziel: nach Zug 20 noch über 50 % Zeit', 'Eröffnung wiederholen, bis die ersten 10 Züge „blind“ sitzen', '1 Blitzpartie mit festem Zeitbudget pro Zug (max. 10 s im Mittelspiel)'] });
  const badOpen = A.open.filter(o => o.n >= 5 && o.name !== 'Unbekannt' && o.s <= s - .12).sort((a, b) => (a.s - s) * Math.sqrt(a.n) - (b.s - s) * Math.sqrt(b.n));
  for (const o of badOpen.slice(0, 2)) W.push({ id:'open-' + o.c + o.slug, title:`Eröffnung: ${o.name} mit ${COLOR[o.c]}`,
    sev:Math.min(90, Math.round((s - o.s) * 220 + Math.min(o.n, 25))),
    fact:`${o.n} Partien, nur ${pct(o.s)} der Punkte (dein Schnitt: ${pct(s)}). Häufigste Variante: ${o.top}.`,
    tips:['Lerne die Hauptlinie bis Zug 8–10 und vor allem die typischen Pläne danach.', 'Spiele deine verlorenen Partien in dieser Eröffnung nach: Wo verlässt du die Theorie?', 'Wenn sie nicht zu dir passt: Wähle eine solidere Alternative und bleib dabei.'],
    link:{ href:'https://www.chess.com/openings/' + encodeURIComponent(o.slug), label:'Eröffnung auf Chess.com ansehen' },
    plan:[`Hauptlinie ${o.name} (${COLOR[o.c]}) durchgehen – 20 Minuten`, `2 eigene Partien mit ${o.name} nachspielen und Fehler notieren`] });
  if (A.l >= 8 && A.short >= .3) W.push({ id:'taktik', title:'Frühe Niederlagen: Taktik und Figurensicherheit',
    sev:Math.min(92, Math.round(A.short * 120)),
    fact:`${pct(A.short)} deiner Niederlagen dauerten höchstens 25 Züge – meist ein Zeichen für übersehene Taktik oder ungeschützte Figuren.`,
    tips:['Vor jedem Zug die Checkliste: Schachs, Schläge, Drohungen – für beide Seiten.', 'Frage nach jedem gegnerischen Zug: „Was will er damit?“', 'Täglich 15 Minuten Taktikaufgaben, lieber langsam und richtig.', 'Entwickle Figuren und rochiere früh, bevor du angreifst.'],
    link:{ href:'https://www.chess.com/puzzles', label:'Taktikaufgaben auf Chess.com' },
    plan:['15 Minuten Taktikaufgaben (Genauigkeit vor Tempo)', 'Fehler-Aufgaben in dieser App lösen', 'Checkliste „Schach – Schlag – Drohung“ in 2 Partien bewusst anwenden'] });
  const ph = A.phase, nl = ph.op + ph.mid + ph.end;
  if (nl >= 8 && ph.end / nl >= .35) W.push({ id:'endspiel', title:'Endspiele',
    sev:Math.min(85, Math.round(ph.end / nl * 110)),
    fact:`${pct(ph.end / nl)} deiner Niederlagen fielen erst nach Zug 40 – oft in Endspielen, die man halten oder gewinnen kann.`,
    tips:['Bauernendspiele: Opposition, Quadratregel, Schlüsselfelder.', 'Turmendspiele: Lucena- und Philidor-Stellung sicher beherrschen.', 'Im Endspiel den König aktiv ins Zentrum bringen.'],
    link:{ href:'https://www.chess.com/drills', label:'Endspiel-Drills auf Chess.com' },
    plan:['Bauernendspiele: Opposition und Quadratregel üben', 'Turmendspiel: Lucena und Philidor aufbauen und gegen den Computer spielen'] });
  const t = A.tilt;
  if (t.nL >= 10 && t.nW >= 10 && t.sW - t.sL >= .1) W.push({ id:'tilt', title:'Tilt nach Niederlagen',
    sev:Math.min(88, Math.round((t.sW - t.sL) * 250)),
    fact:`Direkt nach einer Niederlage holst du nur ${pct(t.sL)} der Punkte, nach einem Sieg ${pct(t.sW)} (${t.nL} Folgepartien).`,
    tips:['Stopp-Regel: Nach zwei Niederlagen in Folge mindestens 20 Minuten Pause.', 'Keine „Revanche“ aus Ärger – erst kurz die verlorene Partie anschauen.', 'Spiele lieber 3 konzentrierte Partien als 10 schnelle.'],
    plan:['Stopp-Regel anwenden: nach 2 Niederlagen Pause', 'Max. 5 Partien heute, nach jeder kurz durchatmen'] });
  if (A.nw >= 10 && A.nb >= 10 && Math.abs(A.sw - A.sb) >= .1) { const c = A.sw < A.sb ? 'w' : 'b';
    W.push({ id:'farbe', title:`Partien mit ${COLOR[c]}`, sev:Math.min(70, Math.round(Math.abs(A.sw - A.sb) * 180)),
      fact:`Mit Weiß holst du ${pct(A.sw)}, mit Schwarz ${pct(A.sb)} der Punkte.`,
      tips:[c === 'w' ? 'Wähle als Weiß ein einfaches System mit klaren Plänen.' : 'Lege dir als Schwarz je eine feste Antwort auf 1.e4 und 1.d4 zu.', `Analysiere gezielt deine letzten Niederlagen mit ${COLOR[c]}.`],
      plan:[`Repertoire mit ${COLOR[c]} festlegen und aufschreiben`] }); }
  const wk = A.opp[0];
  if (wk.n >= 10 && wk.e - wk.s >= .08) W.push({ id:'favorit', title:'Punktverluste gegen schwächere Gegner',
    sev:Math.min(75, Math.round((wk.e - wk.s) * 300)),
    fact:`Gegen schwächere Gegner wären laut Elo ${pct(wk.e)} zu erwarten, du holst ${pct(wk.s)}.`,
    tips:['Nicht unterschätzen: Auch gegen Schwächere jeden Zug auf Drohungen prüfen.', 'Im Vorteil vereinfachen (Figuren tauschen) statt zu riskieren.'],
    plan:['Gewonnene Stellung sauber verwerten: 3 Partien gegen Computer aus Vorteilsstellung'] });
  for (const h of A.hours) if (h.n >= 12 && h.s <= s - .1) W.push({ id:'zeitpunkt' + h.label, title:`Schwächere Ergebnisse ${h.label.split(' ')[0]}`,
    sev:Math.min(60, Math.round((s - h.s) * 200)), fact:`${h.label}: ${pct(h.s)} der Punkte in ${h.n} Partien, sonst ${pct(s)}.`,
    tips:['Spiele gewertete Partien zu deinen besseren Tageszeiten.', 'Müde? Lieber Aufgaben lösen als gewertet spielen.'], plan:['Gewertete Partien nur zu deiner besten Tageszeit'] });
  const sc = SC.data;
  if (sc && sc.games >= 3) {
    const bpg = sc.blunders / sc.games, kinds = Object.entries(sc.kinds).sort((a, b) => b[1] - a[1]);
    if (bpg >= .5) W.push({ id:'patzer', title:kinds[0] ? `Grobe Fehler: ${kinds[0][0]}` : 'Grobe Fehler',
      sev:Math.min(96, Math.round(45 + bpg * 18)),
      fact:`Stockfish findet ${bpg.toFixed(1).replace('.', ',')} grobe Fehler pro analysierter Niederlage. Häufigster Typ: ${kinds[0] ? kinds[0][0] : '–'}` + (sc.pressure ? `; ${pct(sc.pressure)} davon in Zeitnot.` : '.'),
      tips:['Löse die Aufgaben aus deinen eigenen Fehlern im Training – sie zeigen genau deine blinden Flecken.', 'Vor dem Abschicken: „Steht nach meinem Zug etwas ungedeckt?“'],
      plan:['Alle offenen Fehler-Aufgaben in dieser App lösen', 'Vor jedem Zug: „Welche Figur ist nach meinem Zug ungedeckt?“'] });
  }
  return W.sort((a, b) => b.sev - a.sev);
}

/* ---------- rendering helpers ---------- */
function tcChips() {
  const have = Object.keys(TC).filter(k => S.games.some(g => g.tc === k));
  return `<div class="chips" role="group" aria-label="Zeitkontrolle"><button class="chip" data-tc="all" aria-pressed="${S.tc === 'all'}">Alle</button>${have.map(k => `<button class="chip" data-tc="${k}" aria-pressed="${S.tc === k}">${TC[k]} · ${S.games.filter(g => g.tc === k).length}</button>`).join('')}</div>`;
}
function wdl(A) {
  const f = x => A.n ? (x / A.n * 100).toFixed(1) : 0;
  return `<div class="wdl" role="img" aria-label="${A.w} Siege, ${A.d} Remis, ${A.l} Niederlagen"><i class="w" style="width:${f(A.w)}%"></i><i class="d" style="width:${f(A.d)}%"></i><i class="l" style="width:${f(A.l)}%"></i></div>
  <div class="legend"><span><i style="background:var(--good)"></i>${A.w} Siege</span><span><i style="background:var(--draw)"></i>${A.d} Remis</span><span><i style="background:var(--bad)"></i>${A.l} Niederlagen</span></div>`;
}
function weakHTML(w, i, full) {
  return `<div class="weak"><div class="rank">${i + 1}</div><h3>${esc(w.title)}</h3>
  <div><div class="meter" title="Dringlichkeit ${w.sev} von 100"><i style="width:${w.sev}%"></i></div><p>${esc(w.fact)}</p></div>
  <div>${full ? `<ul>${w.tips.map(t => `<li>${esc(t)}</li>`).join('')}</ul>${w.link ? `<p class="more"><a href="${esc(w.link.href)}" target="_blank" rel="noopener">${esc(w.link.label)} ↗</a></p>` : ''}` : `<p class="more hint">Tipp: ${esc(w.tips[0])}</p>`}</div></div>`;
}
function bars(rows, max, bad) {
  return `<div class="bars">${rows.map(r => `<div class="bar"><span>${esc(r.label)}</span><span class="t"><i class="${bad ? 'bad' : ''}" style="width:${max ? Math.max(2, r.v / max * 100) : 0}%"></i></span><b>${esc(r.txt)}</b></div>`).join('')}</div>`;
}
function mainTc(G) {
  if (S.tc !== 'all') return S.tc;
  const c = {}; for (const g of G) c[g.tc] = (c[g.tc] || 0) + 1;
  return Object.entries(c).sort((a, b) => b[1] - a[1])[0]?.[0] || 'blitz';
}
function ratingFig(id, G) {
  const tc = mainTc(G);
  return `<div class="row sp"><h2>Rating ${TC[tc]}</h2><span class="hint">${G.filter(g => g.tc === tc).length} Partien</span></div><div class="fig" id="${id}" data-tc="${tc}"><svg></svg></div>`;
}
function drawRating(box) {
  const s = box.querySelector('svg'), pts = S.games.filter(g => g.tc === box.dataset.tc);
  const W = box.clientWidth, H = box.clientHeight;
  if (pts.length < 2 || !W) { s.innerHTML = `<text x="8" y="24">Zu wenige Partien für eine Kurve.</text>`; return; }
  const m = { l:46, r:W < 520 ? 44 : 60, t:16, b:28 };
  const t0 = pts[0].t, t1 = pts[pts.length - 1].t, rs = pts.map(g => g.mr);
  let lo = Math.floor((Math.min(...rs) - 10) / 50) * 50, hi = Math.ceil((Math.max(...rs) + 10) / 50) * 50;
  const X = t => m.l + (t - t0) / (t1 - t0 || 1) * (W - m.l - m.r), Y = r => m.t + (hi - r) / (hi - lo) * (H - m.t - m.b);
  const step = (hi - lo) / 50 > 6 ? 100 * Math.ceil((hi - lo) / 600) : 50;
  let g = '';
  for (let r = Math.ceil(lo / step) * step; r <= hi; r += step) g += `<line x1="${m.l}" x2="${W - m.r}" y1="${Y(r)}" y2="${Y(r)}" stroke="var(--line)"/><text x="${m.l - 8}" y="${Y(r) + 4}" text-anchor="end">${r}</text>`;
  const d = pts.map((p, i) => (i ? 'L' : 'M') + X(p.t).toFixed(1) + ' ' + Y(p.mr).toFixed(1)).join('');
  const last = pts[pts.length - 1], f = t => new Date(t * 1000).toLocaleDateString('de-DE', { month:'short', year:'2-digit' });
  s.innerHTML = g + `<path d="${d} L${X(t1)} ${H - m.b} L${X(t0)} ${H - m.b}Z" fill="var(--wood)" opacity=".12"/><path d="${d}" fill="none" stroke="var(--wood)" stroke-width="2.2" stroke-linejoin="round"/>
  <circle cx="${X(last.t)}" cy="${Y(last.mr)}" r="4.5" fill="var(--wood)"/><text x="${X(last.t) + 8}" y="${Y(last.mr) + 5}" style="fill:var(--ink);font-weight:700">${last.mr}</text>
  <text x="${m.l}" y="${H - 8}">${f(t0)}</text><text x="${W - m.r}" y="${H - 8}" text-anchor="end">${f(t1)}</text>`;
}
const ro = new ResizeObserver(es => { for (const e of es) drawRating(e.target); });

/* ---------- views ---------- */
function viewConnect() {
  const last = store.get('user', null);
  return `<section class="connect"><div class="hero"><h1>Finde heraus, was dich beim Schach wirklich Punkte kostet.</h1>
  <p class="lead">Schachlernen liest deine öffentlichen Partien von Chess.com, findet deine größten Schwachstellen und stellt dir ein Training daraus zusammen.</p></div>
  <form id="cf" class="panel" novalidate>
    <div class="f"><label for="cu">Chess.com-Benutzername</label><input id="cu" type="text" autocomplete="username" autocapitalize="none" spellcheck="false" placeholder="z. B. magnuscarlsen" value="${esc(last?.u || '')}"></div>
    <div class="f"><label for="cm">Zeitraum</label><select id="cm">${[3, 6, 12].map(n => `<option value="${n}"${(last?.months || 6) === n ? ' selected' : ''}>Letzte ${n} Monate</option>`).join('')}</select></div>
    ${S.error ? `<p class="err" role="alert">${esc(S.error)}</p>` : ''}
    <button class="btn" type="submit">Verbinden und analysieren</button>
    <p class="hint">Ohne Konto bleiben deine Daten nur auf diesem Gerät.</p>
  </form></section>`;
}
function viewOverview(G, A, W) {
  const tc = mainTc(G), rg = S.games.filter(g => g.tc === tc), d = rg.length > 1 ? rg[rg.length - 1].mr - rg[0].mr : 0;
  return `<section class="hero"><p class="hint">${esc(S.prof.name)} · ${A.n} Partien in ${S.months} Monaten</p>
    <h1>${W[0] ? 'Deine größte Baustelle: ' + esc(W[0].title) : 'Keine klare Schwachstelle gefunden'}</h1>${tcChips()}</section>
  <div class="kpis" style="margin-bottom:22px">
    <div class="kpi"><b>${A.n}</b><span>Partien</span></div>
    <div class="kpi"><b>${pct(A.s)}</b><span>Punkte geholt</span></div>
    <div class="kpi"><b>${rg.length ? rg[rg.length - 1].mr : '–'}</b><span>Rating ${TC[tc]}</span></div>
    <div class="kpi"><b class="${d >= 0 ? 'up' : 'down'}">${d >= 0 ? '+' : '−'}${Math.abs(d)}</b><span>Veränderung im Zeitraum</span></div>
  </div>
  <div class="grid2"><div class="panel"><div class="row sp" style="margin-bottom:6px"><h2>Top 3 Schwachstellen</h2><a class="btn ghost sm" href="#schwaechen">Alle Details</a></div>
    ${W.length ? W.slice(0, 3).map((w, i) => weakHTML(w, i, false)).join('') : `<p class="hint">Für eine sichere Aussage brauchst du mehr Partien. Wähle einen längeren Zeitraum oder „Alle“.</p>`}</div>
    <div class="stack"><div class="panel">${ratingFig('rf1', G)}</div>
    <div class="panel"><h2>Bilanz</h2>${wdl(A)}<p class="hint" style="margin-top:12px">Mit Weiß ${pct(A.sw)}, mit Schwarz ${pct(A.sb)} der Punkte.</p></div>
    <div class="panel"><h2>Nächster Schritt</h2><p>${SC.data ? `Du hast ${SC.data.puzzles.filter(p => !p.ok).length} offene Aufgaben aus deinen eigenen Fehlern.` : 'Lass Stockfish deine letzten Niederlagen prüfen – daraus entstehen Aufgaben aus deinen eigenen Fehlern.'}</p><p style="margin-top:12px"><a class="btn" href="#training">Zum Training</a></p></div></div></div>`;
}
function viewWeak(G, A, W) {
  const nl = A.l || 1, hows = Object.entries(A.how).sort((a, b) => b[1] - a[1]);
  const openRows = c => A.open.filter(o => o.c === c).slice(0, 10).map(o => `<tr class="${o.n >= 5 && o.s <= (A.s ?? .5) - .12 ? 'low' : ''}"><td>${esc(o.name)}</td><td class="n">${o.n}</td><td class="n">${o.w}/${o.d}/${o.l}</td><td class="n">${pct(o.s)}</td></tr>`).join('');
  return `<section class="hero"><h1>Deine Schwachstellen</h1><p class="lead">Sortiert nach Dringlichkeit. Grundlage sind ${A.n} Partien${SC.data ? ' und die Stockfish-Analyse deiner Niederlagen' : ''}.</p>${tcChips()}</section>
  <div class="stack"><div class="panel">${W.length ? W.map((w, i) => weakHTML(w, i, true)).join('') : '<p class="hint">Noch keine klaren Muster. Lade mehr Monate oder starte den Fehler-Scan im Training.</p>'}</div>
  <div class="grid2">
    <div class="panel"><h2>So verlierst du</h2>${bars(hows.map(([h, n]) => ({ label:HOW[h] || h, v:n, txt:pct(n / nl) })), hows[0]?.[1], true)}</div>
    <div class="panel"><h2>Wann du verlierst</h2>${bars([{ label:'Eröffnung (bis Zug 15)', v:A.phase.op }, { label:'Mittelspiel (16–40)', v:A.phase.mid }, { label:'Endspiel (ab 41)', v:A.phase.end }].map(r => ({ ...r, txt:pct(r.v / nl) })), Math.max(A.phase.op, A.phase.mid, A.phase.end), true)}<p class="hint" style="margin-top:12px">Anteil deiner ${A.l} Niederlagen nach Partielänge.</p></div>
  </div>
  <div class="panel"><h2>Eröffnungsrepertoire</h2><div class="grid2">${['w', 'b'].map(c => `<div><h3 style="margin-bottom:6px">Mit ${COLOR[c]}</h3><div class="scroll"><table><thead><tr><th>Eröffnung</th><th class="n">Partien</th><th class="n">S/R/N</th><th class="n">Punkte</th></tr></thead><tbody>${openRows(c) || '<tr><td colspan="4" class="hint">Keine Partien</td></tr>'}</tbody></table></div></div>`).join('')}</div><p class="hint" style="margin-top:10px">Rot markiert: mindestens 5 Partien und deutlich unter deinem Schnitt.</p></div>
  <div class="grid2">
    <div class="panel"><h2>Gegnerstärke</h2><div class="scroll"><table><thead><tr><th>Gegner</th><th class="n">Partien</th><th class="n">Erwartet</th><th class="n">Erreicht</th></tr></thead><tbody>${A.opp.map(o => `<tr><td>${o.label}</td><td class="n">${o.n}</td><td class="n">${pct(o.e)}</td><td class="n ${o.n && o.s < o.e - .05 ? 'down' : o.n && o.s > o.e + .05 ? 'up' : ''}">${pct(o.s)}</td></tr>`).join('')}</tbody></table></div></div>
    <div class="panel"><h2>Form und Tageszeit</h2>${bars([{ label:'Nach einem Sieg', v:A.tilt.sW || 0, txt:pct(A.tilt.sW) }, { label:'Nach einer Niederlage', v:A.tilt.sL || 0, txt:pct(A.tilt.sL) }, ...A.hours.filter(h => h.n).map(h => ({ label:h.label.replace(/ \(.*/, ''), v:h.s, txt:pct(h.s) + ' · ' + h.n }))], 1)}<p class="hint" style="margin-top:12px">Punkte in der nächsten Partie innerhalb einer Stunde und nach Uhrzeit.</p></div>
  </div></div>`;
}

/* ---------- training: engine ---------- */
let eng = null;
async function engine() {
  if (eng) return eng;
  const src = await (await fetch(SF_URL)).text();
  const w = new Worker(URL.createObjectURL(new Blob([src], { type:'text/javascript' })));
  let on = null;
  w.onmessage = e => on && on(String(e.data));
  const send = c => w.postMessage(c);
  const wait = (cmd, tok) => new Promise(r => { on = l => { if (l.startsWith(tok)) r(); }; send(cmd); });
  await wait('uci', 'uciok'); send('setoption name Hash value 32'); await wait('isready', 'readyok');
  eng = {
    evalFen(fen, depth = 11) {
      const pos = new Chess(fen);
      if (pos.game_over()) return Promise.resolve({ cp:pos.in_checkmate() ? -2000 : 0, best:null });
      return new Promise(r => {
        let cp = 0, mate = null, fin = false;
        const guard = setTimeout(() => send('stop'), 4000);
        on = l => {
          const m = l.match(/ score (cp|mate) (-?\d+)/);
          if (m) { if (m[1] === 'cp') { cp = +m[2]; mate = null; } else mate = +m[2]; }
          if (l.startsWith('bestmove') && !fin) { fin = true; clearTimeout(guard); const b = l.split(' ')[1]; r({ cp:mate === null ? Math.max(-1500, Math.min(1500, cp)) : mate > 0 ? 2000 : -2000, best:b && b !== '(none)' ? b : null }); }
        };
        send('position fen ' + fen); send(`go depth ${depth} movetime 700`);
      });
    },
    newGame() { send('ucinewgame'); }
  };
  return eng;
}
const wc = cp => 2 / (1 + Math.exp(-0.00368208 * cp)) - 1;
function uciToSan(fen, u) { const c = new Chess(fen); const m = c.move({ from:u.slice(0, 2), to:u.slice(2, 4), promotion:u[4] || 'q' }); return m ? m.san : u; }
async function runScan(count) {
  if (SC.running) return;
  const L = games().filter(g => g.r === 'L' && g.p >= 16).slice(-count).reverse();
  if (!L.length) { SC.msg = 'Keine passenden Niederlagen im gewählten Zeitraum.'; return render(); }
  Object.assign(SC, { running:true, cancel:false, frac:0, msg:'Stockfish wird geladen …' }); render();
  let E;
  try { E = await engine(); } catch { Object.assign(SC, { running:false, msg:'Stockfish konnte nicht geladen werden. Prüfe deine Internetverbindung.' }); return render(); }
  const old = SC.data && SC.data.puzzles || [];
  const res = { at:Date.now(), games:0, blunders:0, mistakes:0, kinds:{}, phase:{ op:0, mid:0, end:0 }, pressure:0, puzzles:[] };
  let low = 0, known = 0;
  const total = L.reduce((s, g) => s + g.p, 0); let doneP = 0;
  for (let gi = 0; gi < L.length && !SC.cancel; gi++) {
    const g = L[gi], ch = new Chess(), fens = [ch.fen()], sans = [];
    for (const san of g.m.split(' ')) { const mv = ch.move(san, { sloppy:true }); if (!mv) break; sans.push(mv.san); fens.push(ch.fen()); }
    E.newGame();
    const ev = [], best = [];
    for (let i = 6; i < fens.length && !SC.cancel; i++) {
      const r = await E.evalFen(fens[i]);
      ev[i] = fens[i].split(' ')[1] === 'w' ? r.cp : -r.cp; best[i] = r.best;
      doneP++; SC.frac = doneP / total; SC.msg = `Partie ${gi + 1} von ${L.length} gegen ${g.on}: Zug ${Math.ceil(i / 2)} von ${Math.ceil(fens.length / 2)}`;
      if (doneP % 4 === 0) paintScan();
    }
    if (SC.cancel) break;
    res.games++;
    const sg = g.c === 'w' ? 1 : -1;
    for (let i = 6; i < sans.length; i++) {
      if ((i % 2 === 0) !== (g.c === 'w') || ev[i + 1] == null || !best[i]) continue;
      const before = wc(sg * ev[i]), drop = before - wc(sg * ev[i + 1]);
      if (drop >= .2 && drop < .3) res.mistakes++;
      if (drop < .3 || before < -.6) continue;
      let kind = 'Taktik übersehen';
      if (Math.abs(ev[i + 1]) >= 2000 && sg * ev[i + 1] < 0) kind = 'Matt übersehen';
      else if (best[i + 1] && new Chess(fens[i + 1]).get(best[i + 1].slice(2, 4))) kind = 'Figur eingestellt';
      else if (sg * ev[i] > 200) kind = 'Vorteil verspielt';
      res.blunders++; res.kinds[kind] = (res.kinds[kind] || 0) + 1;
      res.phase[i <= 30 ? 'op' : i <= 80 ? 'mid' : 'end']++;
      const clk = g.k[Math.floor(i / 2)];
      if (clk != null && g.b) { known++; if (clk < g.b * .15) low++; }
      const prev = old.find(p => p.fen === fens[i]);
      res.puzzles.push({ fen:fens[i], best:best[i], bestSan:uciToSan(fens[i], best[i]), played:sans[i], ev:ev[i], kind, move:Math.floor(i / 2) + 1,
        c:g.c, on:g.on, t:g.t, u:g.u, drop:Math.round(drop * 100), ok:prev ? prev.ok : 0, tries:prev ? prev.tries : 0 });
    }
  }
  res.pressure = known ? low / known : 0;
  if (res.games) { SC.data = res; store.set('scan:' + S.user, res); PZ.src = 'mine'; PZ.list = []; }
  Object.assign(SC, { running:false, msg:res.games ? `Fertig: ${res.games} Partien analysiert, ${res.blunders} grobe Fehler gefunden.` : 'Abgebrochen.' });
  render();
}
function paintScan() {
  const p = $('#scanp'), m = $('#scanm');
  if (p) p.style.width = (SC.frac * 100).toFixed(1) + '%';
  if (m) m.textContent = SC.msg;
}

/* ---------- training: puzzles ---------- */
function puzzleList() {
  if (PZ.src === 'daily') return PZ.daily ? [PZ.daily] : [];
  const P = (SC.data && SC.data.puzzles || []).slice();
  return P.sort((a, b) => (a.ok - b.ok) || (b.tries - a.tries) || (b.drop - a.drop));
}
function loadPuzzle(i) {
  PZ.list = puzzleList();
  if (!PZ.list.length) { PZ.ch = null; return; }
  PZ.idx = (i + PZ.list.length) % PZ.list.length;
  const p = PZ.list[PZ.idx];
  PZ.ch = new Chess(p.fen); PZ.orient = PZ.ch.turn(); PZ.sel = null; PZ.last = null; PZ.step = 0; PZ.done = false; PZ.cls = '';
  PZ.line = p.line || [p.bestSan];
  if (p.line && !p.line.length) { PZ.done = true; PZ.status = 'Tagesaufgabe nicht verfügbar – später erneut versuchen.'; return; }
  PZ.status = p.line ? `${PZ.orient === 'w' ? 'Weiß' : 'Schwarz'} am Zug. Finde die beste Fortsetzung.` : `In der Partie hast du ${p.played} gespielt. Finde den besseren Zug.`;
}
async function loadDaily() {
  if (PZ.dailyBusy) return; PZ.dailyBusy = true;
  PZ.status = 'Tagesaufgabe wird geladen …'; paintBoard();
  try {
    const d = await getJSON('https://api.chess.com/pub/puzzle');
    const { moves } = parseMoves(d.pgn || '');
    const c = new Chess(d.fen), line = [];
    for (const m of moves) { const mv = c.move(m, { sloppy:true }); if (!mv) break; line.push(mv.san); }
    PZ.daily = { fen:d.fen, line, title:d.title, url:d.url };
    loadPuzzle(0);
  } catch { PZ.status = 'Tagesaufgabe nicht verfügbar.'; PZ.daily = { fen:new Chess().fen(), line:[], title:'Tagesaufgabe nicht verfügbar' }; }
  PZ.dailyBusy = false; render();
}
const clean = s => s.replace(/[+#?!]/g, '');
function puzzleResult(ok, msg) {
  const p = PZ.list[PZ.idx];
  PZ.status = msg; PZ.cls = ok ? 'ok' : 'no';
  if (PZ.src === 'mine' && SC.data) {
    const q = SC.data.puzzles.find(x => x.fen === p.fen);
    if (q) { q.tries++; if (ok) q.ok++; store.set('scan:' + S.user, SC.data); }
  }
}
async function tryMove(from, to) {
  const ch = PZ.ch, p = PZ.list[PZ.idx];
  const mv = ch.move({ from, to, promotion:'q' });
  if (!mv) return false;
  PZ.last = [from, to]; PZ.sel = null;
  const want = PZ.line[PZ.step];
  if (clean(mv.san) === clean(want) || ch.in_checkmate()) {
    PZ.step++;
    if (PZ.step < PZ.line.length) {
      PZ.status = 'Richtig – weiter …'; PZ.cls = 'ok'; paintBoard();
      await new Promise(r => setTimeout(r, 450));
      const rep = ch.move(PZ.line[PZ.step], { sloppy:true }); PZ.step++;
      if (rep) PZ.last = [rep.from, rep.to];
      if (PZ.step >= PZ.line.length) { PZ.done = true; puzzleResult(true, 'Gelöst!'); }
    } else { PZ.done = true; puzzleResult(true, p.line ? 'Gelöst!' : `Richtig! ${want} ist der beste Zug.`); }
  } else if (PZ.src === 'mine' && eng) {
    PZ.status = 'Stockfish prüft deinen Zug …'; PZ.cls = ''; paintBoard();
    const r = await eng.evalFen(ch.fen(), 10);
    const sg = PZ.orient === 'w' ? 1 : -1, after = ch.turn() === 'w' ? r.cp : -r.cp;
    if (wc(sg * p.ev) - wc(sg * after) <= .07) { PZ.done = true; puzzleResult(true, `Auch gut! Stockfish bevorzugt ${want}.`); }
    else { ch.undo(); PZ.last = null; puzzleResult(false, 'Nicht der beste Zug – versuch es noch einmal.'); }
  } else { ch.undo(); PZ.last = null; puzzleResult(false, 'Nicht der beste Zug – versuch es noch einmal.'); }
  paintBoard();
  return true;
}
const GLYPH = { k:'♚', q:'♛', r:'♜', b:'♝', n:'♞', p:'♟' };
function paintBoard() {
  const el = $('#board'); if (!el) return;
  const st = $('#pzs'); if (st) { st.textContent = PZ.status; st.className = 'status ' + PZ.cls; }
  const sol = $('#pzsol'); if (sol) sol.hidden = !PZ.ch || PZ.done;
  if (!PZ.ch) { el.innerHTML = ''; return; }
  const files = 'abcdefgh', tg = PZ.sel ? PZ.ch.moves({ square:PZ.sel, verbose:true }) : [];
  let h = '';
  for (let r = 0; r < 8; r++) for (let f = 0; f < 8; f++) {
    const rank = PZ.orient === 'w' ? 8 - r : r + 1, file = PZ.orient === 'w' ? files[f] : files[7 - f], sq = file + rank;
    const pc = PZ.ch.get(sq), t = tg.find(m => m.to === sq);
    const cls = ['sq', (r + f) % 2 ? 'dk' : '', PZ.last && PZ.last.includes(sq) ? 'last' : '', PZ.sel === sq ? 'sel' : '', t ? 'tg' : '', t && pc ? 'cap' : ''].join(' ');
    h += `<div class="${cls}" data-sq="${sq}" role="gridcell" aria-label="${sq}${pc ? ' ' + (pc.color === 'w' ? 'weiß' : 'schwarz') + ' ' + pc.type : ''}">${pc ? `<span class="pc ${pc.color}">${GLYPH[pc.type]}︎</span>` : ''}${f === 0 ? `<span class="co r">${rank}</span>` : ''}${r === 7 ? `<span class="co f">${file}</span>` : ''}</div>`;
  }
  el.innerHTML = h;
}
function boardClick(e) {
  const sq = e.target.closest('[data-sq]')?.dataset.sq;
  if (!sq || !PZ.ch || PZ.done) return;
  const pc = PZ.ch.get(sq);
  if (PZ.sel && PZ.sel !== sq && PZ.ch.moves({ square:PZ.sel, verbose:true }).some(m => m.to === sq)) { tryMove(PZ.sel, sq); return; }
  PZ.sel = pc && pc.color === PZ.ch.turn() && PZ.sel !== sq ? sq : null;
  paintBoard();
}

function weekKey(d = new Date()) { const x = new Date(d); x.setDate(x.getDate() - (x.getDay() + 6) % 7); return x.getFullYear() + '-' + (x.getMonth() + 1) + '-' + x.getDate(); }
function planHTML(W) {
  const gen = ['Eine eigene Niederlage ohne Engine analysieren, dann mit Engine vergleichen', '15 Minuten Taktikaufgaben', '1 Rapid-Partie mit voller Konzentration, danach kurz nachspielen', 'Fehler-Aufgaben in dieser App wiederholen'];
  const src = W.slice(0, 3).filter(w => w.plan && w.plan.length), days = ['Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag', 'Sonntag'];
  const done = store.get('plan:' + S.user + ':' + weekKey(), {}), today = (new Date().getDay() + 6) % 7;
  return `<div class="plan">${days.map((d, i) => {
    const tasks = i === 6 ? ['Wochenrückblick: App aktualisieren und Schwachstellen vergleichen', gen[1]] :
      [src.length ? src[i % src.length].plan[Math.floor(i / src.length) % src[i % src.length].plan.length] : gen[(i + 1) % gen.length], gen[i % gen.length]];
    return `<div class="day${i === today ? ' today' : ''}"><h3>${d}</h3>${tasks.map((t, j) => { const id = i + '-' + j;
      return `<label class="task${done[id] ? ' done' : ''}"><input type="checkbox" data-plan="${id}"${done[id] ? ' checked' : ''}><span>${esc(t)}</span></label>`; }).join('')}</div>`; }).join('')}</div>`;
}
function viewTraining(G, A, W) {
  const sc = SC.data, nL = G.filter(g => g.r === 'L').length;
  if (!PZ.list.length || (PZ.src === 'mine' && PZ.list !== null && !PZ.ch)) loadPuzzle(PZ.idx);
  const p = PZ.list[PZ.idx];
  const kinds = sc ? Object.entries(sc.kinds).sort((a, b) => b[1] - a[1]) : [];
  return `<section class="hero"><h1>Training aus deinen eigenen Partien</h1><p class="lead">Stockfish sucht in deinen Niederlagen die Momente, in denen die Partie gekippt ist. Jede dieser Stellungen wird zu einer Aufgabe.</p></section>
  <div class="stack">
  <div class="trainer"><div><div class="board" id="board" role="grid" aria-label="Schachbrett"></div></div>
    <div class="panel stack">
      <div class="chips" role="group" aria-label="Aufgabenquelle"><button class="chip" data-src="mine" aria-pressed="${PZ.src === 'mine'}">Meine Fehler · ${sc ? sc.puzzles.length : 0}</button><button class="chip" data-src="daily" aria-pressed="${PZ.src === 'daily'}">Tagesaufgabe Chess.com</button></div>
      ${p ? `<div><p class="hint">${PZ.src === 'mine' ? `Aufgabe ${PZ.idx + 1} von ${PZ.list.length} · Zug ${p.move} gegen ${esc(p.on)} · ${new Date(p.t * 1000).toLocaleDateString('de-DE')}` : esc(p.title || 'Tagesaufgabe')}</p>
        ${PZ.src === 'mine' ? `<p style="margin-top:6px"><span class="tag">${esc(p.kind)}</span> <span class="tag g">${p.ok ? 'schon ' + p.ok + '× gelöst' : 'neu'}</span></p>` : ''}</div>
        <p class="status ${PZ.cls}" id="pzs" aria-live="polite">${esc(PZ.status)}</p>
        <div class="row"><button class="btn ghost" id="pzsol">Lösung zeigen</button><button class="btn" id="pznext">${PZ.src === 'mine' ? 'Nächste Aufgabe' : 'Neu laden'}</button></div>
        ${p.u ? `<p class="hint"><a href="${esc(p.u)}" target="_blank" rel="noopener">Ganze Partie auf Chess.com ansehen ↗</a></p>` : p.url ? `<p class="hint"><a href="${esc(p.url)}" target="_blank" rel="noopener">Auf Chess.com öffnen ↗</a></p>` : ''}`
      : `<p>${PZ.src === 'mine' ? 'Noch keine Aufgaben. Starte unten den Fehler-Scan – danach erscheinen hier die Stellungen, in denen du gepatzt hast.' : 'Tagesaufgabe wird geladen …'}</p>`}
    </div></div>
  <div class="grid2">
    <div class="panel"><h2>Fehler-Scan mit Stockfish</h2>
      <p style="margin-bottom:14px">Analysiert deine letzten Niederlagen (${nL} im Filter) direkt auf diesem Gerät. Pro Partie dauert das etwa 30–60 Sekunden.</p>
      ${SC.running ? `<div class="progress"><i id="scanp" style="width:${(SC.frac * 100).toFixed(1)}%"></i></div><p class="hint" id="scanm" style="margin:8px 0 12px">${esc(SC.msg)}</p><button class="btn ghost" id="scanstop">Abbrechen</button>`
      : `<div class="row"><select id="scann" aria-label="Anzahl Partien">${[5, 10, 20].map(n => `<option value="${n}">Letzte ${n} Niederlagen</option>`).join('')}</select><button class="btn" id="scango"${nL ? '' : ' disabled'}>Scan starten</button></div>${SC.msg ? `<p class="hint" style="margin-top:10px">${esc(SC.msg)}</p>` : ''}`}
    </div>
    <div class="panel"><h2>Deine Fehlertypen</h2>${sc ? `${bars(kinds.map(([k, n]) => ({ label:k, v:n, txt:String(n) })), kinds[0]?.[1], true)}
      <p class="hint" style="margin-top:12px">${sc.games} Partien · ${sc.blunders} grobe Fehler · ${sc.mistakes} Ungenauigkeiten · ${pct(sc.pressure)} der groben Fehler in Zeitnot (unter 15 % Restzeit) · Stand ${new Date(sc.at).toLocaleDateString('de-DE')}</p>` : '<p class="hint">Erscheint nach dem ersten Fehler-Scan.</p>'}</div>
  </div>
  <div class="panel"><div class="row sp" style="margin-bottom:12px"><h2>Dein Wochenplan</h2><span class="hint">Aus deinen Top-Schwachstellen erstellt</span></div>${planHTML(W)}</div>
  </div>`;
}
function viewProgress(G, A) {
  const st = S.stats || {}, by = {};
  for (const g of G) { const k = new Date(g.t * 1000).toLocaleDateString('de-DE', { month:'long', year:'numeric' }); (by[k] = by[k] || []).push(g); }
  const months = Object.entries(by).reverse();
  const cards = ['bullet', 'blitz', 'rapid', 'daily'].map(k => [k, st['chess_' + k]]).filter(([, v]) => v && v.last);
  return `<section class="hero"><h1>Fortschritt</h1>${tcChips()}</section><div class="stack">
  <div class="panel">${ratingFig('rf2', G)}</div>
  <div class="grid2"><div class="panel"><h2>Monat für Monat</h2><div class="scroll"><table><thead><tr><th>Monat</th><th class="n">Partien</th><th class="n">Punkte</th><th class="n">Rating am Ende</th></tr></thead><tbody>
    ${months.map(([m, a]) => { const tc = mainTc(G), r = a.filter(g => g.tc === tc); return `<tr><td>${esc(m)}</td><td class="n">${a.length}</td><td class="n">${pct(score(a))}</td><td class="n">${r.length ? r[r.length - 1].mr : '–'}</td></tr>`; }).join('')}</tbody></table></div></div>
  <div class="panel"><h2>Deine Chess.com-Werte</h2><div class="scroll"><table><thead><tr><th>Modus</th><th class="n">Aktuell</th><th class="n">Bestwert</th><th class="n">S/R/N gesamt</th></tr></thead><tbody>
    ${cards.map(([k, v]) => `<tr><td>${TC[k]}</td><td class="n">${v.last.rating}</td><td class="n">${v.best ? v.best.rating : '–'}</td><td class="n">${v.record ? `${v.record.win}/${v.record.draw}/${v.record.loss}` : '–'}</td></tr>`).join('')}
    ${st.tactics && st.tactics.highest ? `<tr><td>Taktik (Bestwert)</td><td class="n">–</td><td class="n">${st.tactics.highest.rating}</td><td class="n">–</td></tr>` : ''}
    ${st.puzzle_rush && st.puzzle_rush.best ? `<tr><td>Puzzle Rush</td><td class="n">–</td><td class="n">${st.puzzle_rush.best.score}</td><td class="n">–</td></tr>` : ''}
    </tbody></table></div>
    <p class="hint" style="margin-top:12px">Tipp: Wiederhole den Fehler-Scan alle zwei Wochen. Sinkt die Zahl grober Fehler pro Partie, wirkt dein Training.</p></div></div></div>`;
}

/* ---------- Konto: Login, Chess.com-Profil beanspruchen, Abgleich ---------- */
const SB = window.supabase && window.SL_CONFIG ? window.supabase.createClient(SL_CONFIG.url, SL_CONFIG.key, { auth:{ persistSession:true, autoRefreshToken:true, detectSessionInUrl:true } }) : null;
const AU = { session:null, profile:null, claim:null, mode:'login', msg:'', err:'', busy:false, recovery:false, guest:store.get('guest', false), ready:!SB, del:false };
const uid = () => AU.session && AU.session.user.id;
let syncT = null, pulling = false;
const syncKey = k => k === 'user' || k.startsWith('scan:') || k.startsWith('plan:');
onStore = k => { if (uid() && !pulling && syncKey(k)) { clearTimeout(syncT); syncT = setTimeout(pushData, 1500); } };
function collect() {
  const d = {};
  try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k.startsWith('sl:') && syncKey(k.slice(3))) d[k.slice(3)] = JSON.parse(localStorage.getItem(k)); } } catch {}
  return d;
}
async function pushData() { if (uid()) await SB.from('user_data').upsert({ user_id:uid(), data:collect(), updated_at:new Date().toISOString() }); }
async function pullData() {
  const { data } = await SB.from('user_data').select('data').eq('user_id', uid()).maybeSingle();
  if (!data || !data.data) return pushData();
  pulling = true; for (const [k, v] of Object.entries(data.data)) store.set(k, v); pulling = false;
}
function clearLocal() {
  try { for (const k of Object.keys(localStorage)) if (k.startsWith('sl:')) localStorage.removeItem(k); } catch {}
}
async function claimApi(body) {
  const { data, error } = await SB.functions.invoke('claim', { body });
  if (error) { let m = 'Der Server ist gerade nicht erreichbar.'; try { m = (await error.context.json()).error || m; } catch {} throw new Error(m); }
  return data;
}
async function afterLogin() {
  AU.err = ''; AU.msg = '';
  const [{ data:p }, { data:c }] = await Promise.all([
    SB.from('profiles').select('chess_username,chess_verified_at').eq('id', uid()).maybeSingle(),
    SB.from('claims').select('chess_username,code,created_at').eq('user_id', uid()).maybeSingle()]);
  AU.profile = p || {}; AU.claim = c || null;
  await pullData().catch(() => {});
  AU.ready = true;
  if (AU.profile.chess_username) {
    const last = store.get('user', {});
    S.tc = last.tc || 'all';
    return connect(AU.profile.chess_username, last.months || 6, false);
  }
  render();
}
async function authAction(fn) {
  AU.busy = true; AU.err = ''; AU.msg = ''; render();
  try { await fn(); } catch (e) { AU.err = e.message || String(e); }
  AU.busy = false; render();
}
const authErr = e => {
  const m = (e && e.message) || '';
  if (/invalid login/i.test(m)) return 'E-Mail oder Passwort ist falsch.';
  if (/already registered|already exists/i.test(m)) return 'Für diese E-Mail gibt es schon ein Konto. Bitte melde dich an.';
  if (/at least|password should/i.test(m)) return 'Das Passwort muss mindestens 8 Zeichen lang sein.';
  if (/rate limit|too many/i.test(m)) return 'Zu viele Versuche. Bitte warte kurz.';
  if (/invalid.*email|email.*invalid/i.test(m)) return 'Bitte gib eine gültige E-Mail-Adresse ein.';
  return m || 'Unbekannter Fehler.';
};

function viewAuth() {
  const reg = AU.mode === 'register', forgot = AU.mode === 'forgot';
  return `<section class="connect"><div class="hero"><h1>Finde heraus, was dich beim Schach wirklich Punkte kostet.</h1>
  <p class="lead">Melde dich an, verbinde dein Chess.com-Profil und trainiere auf iPhone, iPad und Mac mit denselben Daten.</p></div>
  <form id="af" class="panel" novalidate>
    ${forgot ? '' : `<div class="chips" role="group" aria-label="Anmelden oder registrieren"><button type="button" class="chip" data-mode="login" aria-pressed="${!reg}">Anmelden</button><button type="button" class="chip" data-mode="register" aria-pressed="${reg}">Konto erstellen</button></div>`}
    ${forgot ? '<h2>Passwort zurücksetzen</h2><p class="hint">Wir schicken dir einen Link, mit dem du ein neues Passwort festlegst.</p>' : ''}
    <div class="f"><label for="ae">E-Mail</label><input id="ae" type="email" autocomplete="email" autocapitalize="none" spellcheck="false" required></div>
    ${forgot ? '' : `<div class="f"><label for="ap">Passwort</label><input id="ap" type="password" autocomplete="${reg ? 'new-password' : 'current-password'}" minlength="8" required>${reg ? '<span class="hint">Mindestens 8 Zeichen.</span>' : ''}</div>`}
    ${AU.err ? `<p class="err" role="alert">${esc(AU.err)}</p>` : ''}${AU.msg ? `<p class="ok" role="status">${esc(AU.msg)}</p>` : ''}
    <button class="btn" type="submit"${AU.busy ? ' disabled' : ''}>${AU.busy ? 'Bitte warten …' : forgot ? 'Link senden' : reg ? 'Konto erstellen' : 'Anmelden'}</button>
    <div class="row sp">${forgot ? '<button type="button" class="linkbtn" data-mode="login">Zurück zur Anmeldung</button>' : '<button type="button" class="linkbtn" data-mode="forgot">Passwort vergessen?</button>'}<button type="button" class="linkbtn" id="guest">Ohne Konto ausprobieren</button></div>
  </form></section>`;
}
function viewRecovery() {
  return `<section class="connect"><div class="hero"><h1>Neues Passwort festlegen</h1></div>
  <form id="rf" class="panel" novalidate><div class="f"><label for="rp">Neues Passwort</label><input id="rp" type="password" autocomplete="new-password" minlength="8" required><span class="hint">Mindestens 8 Zeichen.</span></div>
  ${AU.err ? `<p class="err" role="alert">${esc(AU.err)}</p>` : ''}<button class="btn" type="submit"${AU.busy ? ' disabled' : ''}>Passwort speichern</button></form></section>`;
}
function viewClaim() {
  const c = AU.claim;
  return `<section class="connect" style="max-width:640px"><div class="hero"><h1>Beanspruche dein Chess.com-Profil</h1>
  <p class="lead">Damit nur du deine Analyse unter deinem Namen führst, bestätigst du einmalig, dass dir das Chess.com-Profil gehört.</p></div>
  ${c ? `<div class="panel stack"><p>Profil: <b>${esc(c.chess_username)}</b></p>
    <div class="codebox"><span>Dein Bestätigungscode</span><b id="ccode">${esc(c.code)}</b><button type="button" class="btn ghost sm" id="ccopy">Kopieren</button></div>
    <ol class="steps"><li>Öffne auf Chess.com <a href="https://www.chess.com/settings" target="_blank" rel="noopener">Einstellungen → Profil ↗</a>.</li>
    <li>Trage den Code in das Feld <b>„Ort“</b> (Location) ein und speichere. Du kannst ihn nach der Bestätigung wieder löschen.</li>
    <li>Komm zurück und tippe auf <b>Jetzt prüfen</b>.</li></ol>
    ${AU.err ? `<p class="err" role="alert">${esc(AU.err)}</p>` : ''}${AU.msg ? `<p class="ok" role="status">${esc(AU.msg)}</p>` : ''}
    <div class="row"><button class="btn" id="cverify"${AU.busy ? ' disabled' : ''}>${AU.busy ? 'Wird geprüft …' : 'Jetzt prüfen'}</button><button class="btn ghost" id="crestart">Anderes Profil</button></div></div>`
  : `<form id="clf" class="panel" novalidate autocomplete="off"><div class="f"><label for="clu">Dein Spielername auf Chess.com</label><input id="clu" name="chessplayer" type="search" inputmode="text" enterkeyhint="go" autocapitalize="none" autocorrect="off" spellcheck="false" autocomplete="off" data-1p-ignore data-lpignore="true" placeholder="z. B. Tee_Zucker" value="${esc(AU.lastName || store.get('user', {}).u || '')}"></div>
    ${AU.err ? `<p class="err" role="alert">${esc(AU.err)}</p>` : ''}
    <button class="btn" type="submit"${AU.busy ? ' disabled' : ''}>${AU.busy ? 'Bitte warten …' : 'Weiter'}</button></form>`}
  <p class="hint">Angemeldet als ${esc(AU.session.user.email)} · <button type="button" class="linkbtn" id="signout">Abmelden</button></p></section>`;
}
function viewAccount() {
  const p = AU.profile || {};
  return `<section class="hero"><h1>Dein Konto</h1></section><div class="grid2">
  <div class="panel stack"><h2>Anmeldung</h2><p>${esc(AU.session.user.email)}</p>
    <form id="pwf" class="stack" novalidate><div class="f"><label for="np">Neues Passwort</label><input id="np" type="password" autocomplete="new-password" minlength="8"></div><button class="btn ghost" type="submit">Passwort ändern</button></form>
    <button class="btn" id="signout">Abmelden</button></div>
  <div class="panel stack"><h2>Chess.com-Profil</h2>
    ${p.chess_username ? `<p><b>${esc(p.chess_username)}</b> <span class="tag g">bestätigt</span></p><p class="hint">Bestätigt am ${new Date(p.chess_verified_at).toLocaleDateString('de-DE')}. Deine Trainingsdaten werden mit deinem Konto auf allen Geräten abgeglichen.</p>
    <button class="btn ghost" id="release">Profil-Zuordnung lösen</button>` : '<p>Noch kein Profil bestätigt.</p>'}
    <h3 style="margin-top:12px">Konto löschen</h3><p class="hint">Löscht dein Konto und alle gespeicherten Trainingsdaten endgültig.</p>
    ${AU.del ? '<div class="row"><button class="btn danger" id="delyes">Ja, endgültig löschen</button><button class="btn ghost" id="delno">Abbrechen</button></div>' : '<button class="btn ghost" id="delask">Konto löschen …</button>'}
    ${AU.err ? `<p class="err" role="alert">${esc(AU.err)}</p>` : ''}${AU.msg ? `<p class="ok" role="status">${esc(AU.msg)}</p>` : ''}</div></div>`;
}
function guestBanner() {
  return SB ? `<p class="hint" style="margin-top:12px">Du nutzt die App ohne Konto. <button type="button" class="linkbtn" id="toauth">Anmelden</button>, um dein Profil zu beanspruchen und Daten zwischen Geräten abzugleichen.</p>` : '';
}

/* ---------- main render ---------- */
function render() {
  const main = $('#main');
  ro.disconnect();
  const hash = location.hash.slice(1);
  if (!AU.ready) { main.innerHTML = '<p class="hint pad">Anmeldung wird geprüft …</p>'; return; }
  document.body.classList.toggle('nouser', !S.user);
  const who = $('#who');
  if (SB && AU.recovery) { who.innerHTML = ''; main.innerHTML = viewRecovery(); return; }
  if (SB && !AU.session && !AU.guest) { who.innerHTML = ''; main.innerHTML = viewAuth(); return; }
  if (S.loading) { main.innerHTML = `<section class="connect"><h2>${esc(S.loading)}</h2><div class="progress"><i style="width:60%"></i></div><p class="hint">Chess.com erlaubt nur eine Anfrage nach der anderen – das kann kurz dauern.</p></section>`; return; }
  who.innerHTML = AU.session
    ? `${S.user ? '<button class="btn ghost sm" id="refresh" title="Partien neu laden">Aktualisieren</button>' : ''}<a class="btn ghost sm" href="#konto" title="Dein Konto">${esc(AU.profile && AU.profile.chess_username || 'Konto')}${AU.profile && AU.profile.chess_username ? ' ✓' : ''}</a>`
    : S.user ? `<button class="btn ghost sm" id="refresh" title="Partien neu laden">Aktualisieren</button><button class="btn ghost sm" id="logout" title="Anderes Profil">${esc(S.prof.name)} ✕</button>` : '';
  if (AU.session && hash === 'konto') { main.innerHTML = viewAccount(); return; }
  if (AU.session && !(AU.profile && AU.profile.chess_username)) { main.innerHTML = viewClaim(); return; }
  if (!S.user) { main.innerHTML = viewConnect() + guestBanner(); return; }
  const tab = TABS.includes(hash) ? hash : 'uebersicht';
  for (const a of document.querySelectorAll('#nav a')) { if (a.dataset.tab === tab) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); }
  const G = games(), A = analyze(G), W = weaknesses(A);
  if (!G.length) { main.innerHTML = `<section class="hero"><h1>Keine Partien gefunden</h1><p class="lead">Im gewählten Zeitraum gibt es keine Standardschach-Partien.</p>${tcChips()}</section>`; return; }
  main.innerHTML = tab === 'schwaechen' ? viewWeak(G, A, W) : tab === 'training' ? viewTraining(G, A, W) : tab === 'fortschritt' ? viewProgress(G, A) : viewOverview(G, A, W);
  for (const f of main.querySelectorAll('.fig')) ro.observe(f);
  paintBoard();
  if (tab === 'training' && PZ.src === 'daily' && !PZ.daily && !PZ.dailyBusy) loadDaily();
}
function resetGame() { S.user = null; S.games = []; SC.data = null; PZ.list = []; PZ.ch = null; }

/* ---------- events ---------- */
document.addEventListener('submit', e => {
  const id = e.target.id; if (!['cf', 'af', 'rf', 'clf', 'pwf'].includes(id)) return;
  e.preventDefault();
  if (id === 'cf') return connect($('#cu').value, +$('#cm').value, false);
  if (id === 'af') {
    const email = $('#ae').value.trim(), pw = $('#ap') ? $('#ap').value : '';
    if (!email) { AU.err = 'Bitte gib deine E-Mail-Adresse ein.'; return render(); }
    return authAction(async () => {
      const here = location.origin + location.pathname;
      if (AU.mode === 'forgot') { const { error } = await SB.auth.resetPasswordForEmail(email, { redirectTo:here }); if (error) throw new Error(authErr(error)); AU.msg = 'Wenn ein Konto existiert, ist der Link unterwegs. Schau in dein Postfach.'; return; }
      if (pw.length < 8) throw new Error('Das Passwort muss mindestens 8 Zeichen lang sein.');
      const { data, error } = AU.mode === 'register' ? await SB.auth.signUp({ email, password:pw, options:{ emailRedirectTo:here } }) : await SB.auth.signInWithPassword({ email, password:pw });
      if (error) throw new Error(authErr(error));
      if (!data.session) { AU.msg = 'Fast fertig: Bitte bestätige deine E-Mail-Adresse über den Link in der Mail.'; return; }
      AU.session = data.session; AU.guest = false; store.del('guest'); resetGame(); clearLocal();
      await afterLogin();
    });
  }
  if (id === 'rf') { const pw = $('#rp').value; return authAction(async () => {
    if (pw.length < 8) throw new Error('Das Passwort muss mindestens 8 Zeichen lang sein.');
    const { error } = await SB.auth.updateUser({ password:pw }); if (error) throw new Error(authErr(error));
    AU.recovery = false; history.replaceState(null, '', location.pathname); await afterLogin();
  }); }
  if (id === 'pwf') { const pw = $('#np').value; return authAction(async () => {
    if (pw.length < 8) throw new Error('Das Passwort muss mindestens 8 Zeichen lang sein.');
    const { error } = await SB.auth.updateUser({ password:pw }); if (error) throw new Error(authErr(error));
    AU.msg = 'Passwort geändert.';
  }); }
  if (id === 'clf') { const name = normUser($('#clu').value); AU.lastName = $('#clu').value.trim(); return authAction(async () => {
    if (!name) throw new Error('Bitte gib deinen Spielernamen auf Chess.com ein.');
    if (name.includes('@') && name.includes('.')) throw new Error(`„${name}“ sieht aus wie eine E-Mail-Adresse. Gib bitte deinen Spielernamen auf Chess.com ein (z. B. Tee_Zucker). Safari füllt das Feld manchmal automatisch aus.`);
    const r = await claimApi({ action:'start', username:name });
    AU.claim = { chess_username:r.username, code:r.code };
    if (r.takenByOther) AU.msg = 'Hinweis: Dieses Profil ist schon einem anderen Konto zugeordnet. Mit der Bestätigung geht es auf dein Konto über.';
  }); }
});
document.addEventListener('click', e => {
  const t = e.target.closest('button,[data-sq]'); if (!t) return;
  if (t.dataset.sq) return boardClick(e);
  if (t.dataset.mode) { AU.mode = t.dataset.mode; AU.err = ''; AU.msg = ''; return render(); }
  if (t.dataset.tc) { S.tc = t.dataset.tc; const u = store.get('user', {}); u.tc = S.tc; store.set('user', u); PZ.list = []; return render(); }
  if (t.dataset.src) { PZ.src = t.dataset.src; PZ.list = []; PZ.idx = 0; PZ.status = ''; return render(); }
  switch (t.id) {
    case 'refresh': return connect(S.user, S.months, false);
    case 'logout': resetGame(); store.del('user'); location.hash = ''; return render();
    case 'guest': AU.guest = true; store.set('guest', true); AU.err = ''; return render();
    case 'toauth': AU.guest = false; store.del('guest'); resetGame(); store.del('user'); return render();
    case 'signout': return authAction(async () => { clearTimeout(syncT); await pushData().catch(() => {}); await SB.auth.signOut(); AU.session = null; AU.profile = null; AU.claim = null; resetGame(); clearLocal(); location.hash = ''; });
    case 'cverify': return authAction(async () => {
      const r = await claimApi({ action:'verify' });
      if (!r.ok) throw new Error(r.error);
      AU.profile = { chess_username:r.username, chess_verified_at:new Date().toISOString() }; AU.claim = null;
      const last = store.get('user', {}); location.hash = 'uebersicht';
      await connect(r.username, last.months || 6, false);
    });
    case 'crestart': AU.claim = null; AU.err = ''; AU.msg = ''; return render();
    case 'ccopy': navigator.clipboard && navigator.clipboard.writeText(AU.claim.code).then(() => { t.textContent = 'Kopiert'; }, () => {}); return;
    case 'release': return authAction(async () => { await claimApi({ action:'release' }); AU.profile = {}; resetGame(); location.hash = ''; });
    case 'delask': AU.del = true; return render();
    case 'delno': AU.del = false; return render();
    case 'delyes': return authAction(async () => { await claimApi({ action:'delete' }); await SB.auth.signOut().catch(() => {}); AU.session = null; AU.profile = null; AU.del = false; resetGame(); clearLocal(); location.hash = ''; });
    case 'scango': return runScan(+$('#scann').value);
    case 'scanstop': SC.cancel = true; SC.msg = 'Wird abgebrochen …'; return paintScan();
    case 'pznext': if (PZ.src === 'daily') return loadDaily(); loadPuzzle(PZ.idx + 1); return render();
    case 'pzsol': { const want = PZ.line[PZ.step]; if (!want) return; const mv = PZ.ch.move(want, { sloppy:true }); if (mv) PZ.last = [mv.from, mv.to]; PZ.done = true; puzzleResult(false, `Lösung: ${want}`); return paintBoard(); }
  }
});
document.addEventListener('change', e => {
  const id = e.target.dataset.plan; if (!id) return;
  const k = 'plan:' + S.user + ':' + weekKey(), d = store.get(k, {});
  d[id] = e.target.checked; store.set(k, d); e.target.closest('.task').classList.toggle('done', e.target.checked);
});
addEventListener('hashchange', render);
addEventListener('pagehide', () => { if (syncT) { clearTimeout(syncT); pushData(); } });

/* ---------- boot ---------- */
async function boot() {
  if (typeof Chess === 'undefined') { $('#main').innerHTML = '<p class="err pad">Die Schach-Bibliothek konnte nicht geladen werden. Bitte prüfe deine Internetverbindung und lade neu.</p>'; return; }
  if (SB) {
    const isRecovery = /type=recovery/.test(location.hash);
    SB.auth.onAuthStateChange((ev, session) => {
      AU.session = session;
      if (ev === 'PASSWORD_RECOVERY') { AU.recovery = true; AU.ready = true; render(); }
    });
    try { const { data } = await SB.auth.getSession(); AU.session = data.session; } catch {}
    if (isRecovery || AU.recovery) { AU.recovery = true; AU.ready = true; return render(); }
    if (AU.session) { try { return await afterLogin(); } catch { AU.ready = true; } }
    AU.ready = true;
  }
  const last = store.get('user', null);
  if ((!SB || AU.guest) && last && last.u) { S.tc = last.tc || 'all'; return connect(last.u, last.months || 6, false); }
  render();
}
boot();
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  const hadSW = !!navigator.serviceWorker.controller;
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadSW && !reloaded && !SC.running) { reloaded = true; location.reload(); } });
  navigator.serviceWorker.register('sw.js', { updateViaCache:'none' }).then(r => r.update()).catch(() => {});
}
}
