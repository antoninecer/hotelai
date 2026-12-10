'use strict';
// Provider overview + weekly watch. Once a week the app (1) tests the connection of every selected provider and (2) reads the
// pricing/terms pages of the selected providers and of the known alternatives, and reports changes of prices or terms to the owner.
// It detects changes and lists alternatives; it does not decide anything: a human confirms any switch in /admin.
const crypto = require('node:crypto');
const WEEK = 7 * 24 * 3600e3;
module.exports = function init({ app, db, env, overrides, PROV, prov, admin, json, mailer, stripe, sendMail, now, PARAMS }) {
  db.exec(`CREATE TABLE IF NOT EXISTS provider_pages(url TEXT PRIMARY KEY, hash TEXT, lines TEXT, len INTEGER, fetched INTEGER, err TEXT);
    CREATE TABLE IF NOT EXISTS provider_events(id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER, cat TEXT, prov TEXT, kind TEXT, url TEXT, summary TEXT, seen INTEGER DEFAULT 0);
    CREATE TABLE IF NOT EXISTS provider_state(k TEXT PRIMARY KEY, v TEXT);`);
  const getS = k => { const r = db.prepare('SELECT v FROM provider_state WHERE k=?').get(k); return r ? JSON.parse(r.v) : null; };
  const setS = (k, v) => db.prepare('INSERT INTO provider_state(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').run(k, JSON.stringify(v));
  const BYKEY = Object.fromEntries(PARAMS.map(p => [p.key, p]));
  const urlsOf = (cat, id) => { const r = db.prepare('SELECT v FROM settings WHERE k=?').get(`watch:${cat}:${id}`); return r ? JSON.parse(r.v) : (PROV[cat].options[id].urls || []); };
  const okUrl = u => { try { const x = new URL(u); if (!/^https?:$/.test(x.protocol)) return false; const h = x.hostname; if (process.env.WATCH_ALLOW_LOCAL === '1' && /^(localhost|127\.0\.0\.1)$/.test(h)) return true; if (x.protocol !== 'https:') return false; return !/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|0\.|\[)/.test(h) && !/\.(local|internal)$/.test(h); } catch { return false; } };
  const PRICE = /(?:[€$£]\s?\d[\d.,]*|\d[\d\s.,]*\s?(?:€|eur|kč|czk|usd|\$|%|euro))/gi;
  const textOf = html => html.replace(/<(script|style|noscript)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&euro;/g, '€').replace(/&#?\w+;/g, ' ').replace(/\s+/g, ' ').trim();
  const keyLines = t => { const out = new Set(); let m; PRICE.lastIndex = 0; while ((m = PRICE.exec(t)) && out.size < 300) out.add(t.slice(Math.max(0, m.index - 45), m.index + m[0].length + 20).replace(/\s+/g, ' ').trim()); return [...out]; };
  async function fetchText(url) { return textOf(await require('./safefetch').fetchText(url, { headers: { 'user-agent': 'HotelAI-ProviderWatch/1.0 (+weekly check of pricing and terms)', accept: 'text/html,*/*' }, maxBytes: 3e6 })); }
  const labelOf = (cat, id) => (PROV[cat].options[id] || {}).label || id;
  async function checkUrl(cat, id, url, baseline) {
    const old = db.prepare('SELECT * FROM provider_pages WHERE url=?').get(url);
    let text, err = null; try { text = await fetchText(url); if (text.length < 200) throw new Error('prázdná stránka'); } catch (e) { err = e.name === 'AbortError' ? 'timeout' : e.message; }
    const ev = (kind, summary) => db.prepare('INSERT INTO provider_events(at,cat,prov,kind,url,summary) VALUES(?,?,?,?,?,?)').run(now(), cat, id, kind, url, JSON.stringify(summary));
    if (err) { if (!baseline && old && !old.err) ev('unreachable', { error: err }); db.prepare('INSERT INTO provider_pages(url,err,fetched) VALUES(?,?,?) ON CONFLICT(url) DO UPDATE SET err=excluded.err, fetched=excluded.fetched').run(url, err, now()); return; }
    const hash = crypto.createHash('sha256').update(text).digest('hex'), lines = keyLines(text);
    if (old && old.hash && !baseline && old.hash !== hash) {
      const ol = JSON.parse(old.lines || '[]'), added = lines.filter(x => !ol.includes(x)).slice(0, 6), removed = ol.filter(x => !lines.includes(x)).slice(0, 6), legal = /(legal|terms|ssa|podmin|vop|privacy)/i.test(url);
      if (added.length || removed.length) ev('price', { added, removed }); else if (legal) ev('terms', { from: old.len, to: text.length });
    }
    db.prepare('INSERT INTO provider_pages(url,hash,lines,len,fetched,err) VALUES(?,?,?,?,?,NULL) ON CONFLICT(url) DO UPDATE SET hash=excluded.hash, lines=excluded.lines, len=excluded.len, fetched=excluded.fetched, err=NULL').run(url, hash, JSON.stringify(lines), text.length, now());
  }
  const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rj) => setTimeout(() => rj(new Error('timeout')), ms))]);
  async function health(cat) {
    const id = prov(cat), o = PROV[cat].options[id] || {}; let r;
    try {
      if (cat === 'mail') { if (!mailer.on) throw new Error('chybí SMTP server'); if (id !== 'custom' && (!env.SMTP_USER || !env.SMTP_PASS)) throw new Error('chybí uživatel nebo heslo'); await withTimeout(mailer.verify(), 20000); r = { ok: true, msg: 'SMTP přihlášení v pořádku' }; }
      else if (cat === 'card') { if (id === 'none') r = { ok: true, msg: 'vypnuto' }; else { if (!env.STRIPE_SECRET_KEY) throw new Error('chybí tajný klíč'); await withTimeout(stripe.balance.retrieve(), 20000); r = { ok: true, msg: (/^(sk|rk)_test/.test(env.STRIPE_SECRET_KEY) ? 'testovací režim, ' : 'ostrý režim, ') + 'klíč funguje' + (env.STRIPE_WEBHOOK_SECRET ? '' : '; chybí webhook secret') }; } }
      else if (cat === 'invoicing') r = id === 'none' ? { ok: true, msg: 'ruční fakturace' } : (env.IDOKLAD_CLIENT_ID && env.IDOKLAD_CLIENT_SECRET ? { ok: true, msg: 'údaje vyplněny (živý test při vystavení faktury)' } : { ok: false, msg: 'chybí Client ID nebo Secret' });
      else if (cat === 'bank') r = id === 'manual' ? { ok: true, msg: 'ruční potvrzování' } : (env.FIO_TOKEN ? { ok: true, msg: 'token vyplněn' } : { ok: false, msg: 'chybí token Fio' });
    } catch (e) { r = { ok: false, msg: String(e.message || e).slice(0, 160) }; }
    r.at = now(); r.prov = id; const h = getS('health') || {}; h[cat] = r; setS('health', h); return r;
  }
  const alternativesOf = (cat, id) => Object.entries(PROV[cat].options).filter(([k]) => k !== id).map(([k, o]) => ({ id: k, label: o.label, adapter: o.adapter, note: o.note || '' }));
  async function runCheck({ manual } = {}) {
    const first = !getS('lastRun'), started = now(), healthRes = {};
    for (const cat of ['mail', 'card', 'invoicing', 'bank']) healthRes[cat] = await health(cat);
    const before = db.prepare('SELECT COALESCE(MAX(id),0) m FROM provider_events').get().m;
    for (const cat of ['mail', 'card', 'invoicing', 'bank']) for (const [id] of Object.entries(PROV[cat].options)) for (const u of urlsOf(cat, id)) { try { await checkUrl(cat, id, u, first); } catch (e) { console.error('watch', u, e.message); } }
    const evs = db.prepare('SELECT * FROM provider_events WHERE id>? ORDER BY id').all(before);
    setS('lastRun', { at: started, first, events: evs.length });
    const lines = [];
    for (const cat of ['mail', 'card', 'invoicing', 'bank']) {
      const sel = prov(cat), h = healthRes[cat], alts = alternativesOf(cat, sel), ready = alts.filter(a => a.adapter).map(a => a.label), later = alts.filter(a => !a.adapter).map(a => a.label.replace(/ \(adaptér.*$/, ''));
      if (!h.ok) lines.push(`• ${PROV[cat].label}: připojení ${labelOf(cat, sel)} NEFUNGUJE (${h.msg}). Doporučení: opravte přihlašovací údaje v záložce Dodavatelé` + (ready.length ? `, nebo přepněte na jinou dostupnou volbu (${ready.join(', ')}).` : '.'));
      for (const e of evs.filter(x => x.cat === cat)) {
        const s = JSON.parse(e.summary), mine = e.prov === sel;
        const what = e.kind === 'price' ? `změnily se ceny nebo poplatky na ${e.url}` + (s.added.length ? `\n    nově: ${s.added.slice(0, 3).join(' | ')}` : '') + (s.removed.length ? `\n    dříve: ${s.removed.slice(0, 3).join(' | ')}` : '') : e.kind === 'terms' ? `změnil se text podmínek na ${e.url}` : `stránka ${e.url} není dostupná (${s.error})`;
        lines.push(`• ${PROV[cat].label} – ${labelOf(cat, e.prov)}${mine ? ' (váš aktuální)' : ' (alternativa)'}: ${what}` + (mine && e.kind !== 'unreachable' ? `\n    Doporučení: zkontrolujte nové podmínky a porovnejte s alternativami. Ihned přepnutelné: ${ready.join(', ') || 'žádné'}. Vyžaduje doplnění adaptéru: ${later.join(', ') || 'žádné'}.` : ''));
      }
    }
    if (lines.length && !first) {
      const to = env.OWNER_EMAIL || env.SUPPORT_EMAIL;
      if (to) await sendMail(to, '[Dodavatelé] Týdenní kontrola: je co řešit', `Dobrý den,\n\ntýdenní kontrola dodavatelů služeb pro Hotel AI Visibility našla:\n\n${lines.join('\n\n')}\n\nZměnu dodavatele provedete v administraci → Dodavatelé (rozbalovací nabídka). Kontrola jen hlásí změny na veřejných stránkách dodavatelů a stav připojení; o přepnutí rozhodujete vy. Odkazy a poznámky jsou orientační, ověřte je u dodavatele.\n`);
    }
    return { events: evs.length, problems: Object.entries(healthRes).filter(([, v]) => !v.ok).map(([k]) => k), first };
  }
  // ---------- API ----------
  app.get('/api/admin/providers', admin, (req, res) => {
    const H = getS('health') || {}, last = getS('lastRun');
    const cats = ['mail', 'card', 'invoicing', 'bank'].map(cat => ({
      id: cat, label: PROV[cat].label, what: PROV[cat].what, selected: prov(cat),
      options: Object.entries(PROV[cat].options).map(([id, o]) => ({ id, label: o.label, adapter: o.adapter, hint: o.hint || '', note: o.note || '',
        urls: urlsOf(cat, id), fields: (o.fields || []).map(k => { const p = BYKEY[k]; return { key: k, label: p.label, type: p.type, what: p.what, effect: p.effect, value: p.type === 'secret' ? (env[k] ? '••••••' : '') : (env[k] || ''), } }) })),
      health: H[cat] || null }));
    const events = db.prepare('SELECT * FROM provider_events ORDER BY id DESC LIMIT 60').all().map(e => ({ ...e, summary: JSON.parse(e.summary), label: labelOf(e.cat, e.prov), catLabel: PROV[e.cat].label, mine: prov(e.cat) === e.prov }));
    res.json({ categories: cats, events, unseen: db.prepare('SELECT COUNT(*) n FROM provider_events WHERE seen=0').get().n, lastRun: last, nextRun: last ? last.at + WEEK : null });
  });
  app.post('/api/admin/providers/:cat/test', admin, json, async (req, res) => { if (!PROV[req.params.cat] || typeof PROV[req.params.cat] !== 'object') return res.status(404).json({ error: 'Neznámá kategorie' }); res.json(await health(req.params.cat)); });
  app.put('/api/admin/providers/:cat/:prov/urls', admin, json, (req, res) => {
    const { cat, prov: id } = req.params; if (!PROV[cat] || !PROV[cat].options || !PROV[cat].options[id]) return res.status(404).json({ error: 'Neznámý dodavatel' });
    const urls = (Array.isArray(req.body.urls) ? req.body.urls : []).map(x => String(x).trim()).filter(Boolean).slice(0, 5);
    if (!urls.every(okUrl)) return res.status(400).json({ error: 'Povoleny jsou jen veřejné adresy https://.' });
    db.prepare('INSERT INTO settings(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').run(`watch:${cat}:${id}`, JSON.stringify(urls)); res.json({ ok: true, urls });
  });
  app.post('/api/admin/providers/check', admin, json, async (req, res) => { try { res.json(await runCheck({ manual: true })); } catch (e) { res.status(500).json({ error: e.message }); } });
  app.post('/api/admin/providers/seen', admin, json, (req, res) => { db.prepare('UPDATE provider_events SET seen=1').run(); res.json({ ok: true }); });
  // ---------- schedule: hourly tick, runs when the last run is older than 7 days (first run 1 minute after start = baseline) ----------
  const tick = () => { const last = getS('lastRun'); if (!last || now() - last.at >= WEEK) runCheck().catch(e => console.error('weekly provider check', e.message)); };
  setTimeout(tick, 60e3).unref(); setInterval(tick, 3600e3).unref();
  return { runCheck, health };
};
