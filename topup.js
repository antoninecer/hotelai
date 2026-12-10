'use strict';
// Top-up links for AI model providers (shown in the app when a model reports insufficient funds/quota).
// Once a week every link is checked: it must be https, end on a host that belongs to the provider, and answer (page or sign-in redirect).
// Pages behind a sign-in cannot be read without credentials, so "login" means: reachable and ends on the provider's own sign-in. A human can still check it from /admin.
const sf = require('./safefetch');
const WEEK = 7 * 24 * 3600e3;
const DEF = {
  openai: { label: 'OpenAI (ChatGPT)', url: 'https://platform.openai.com/settings/organization/billing/overview', alt: 'https://platform.openai.com/', hosts: ['openai.com'] },
  anthropic: { label: 'Anthropic (Claude)', url: 'https://platform.claude.com/settings/billing', alt: 'https://platform.claude.com/', hosts: ['claude.com', 'anthropic.com', 'claude.ai'] },
  gemini: { label: 'Google (Gemini)', url: 'https://aistudio.google.com/billing', alt: 'https://aistudio.google.com/', hosts: ['google.com'] },
  perplexity: { label: 'Perplexity', url: 'https://console.perplexity.ai/', alt: 'https://www.perplexity.ai/', hosts: ['perplexity.ai'] },
};
const BILL = /(billing|credit|balance|payment|prepay|top.?up|buy|invoice|plan|usage|fakturac|platb|kredit)/i;
const hostOk = (h, hosts) => hosts.some(d => h === d || h.endsWith('.' + d));
module.exports = function init({ app, db, env, admin, json, sendMail, now }) {
  db.exec(`CREATE TABLE IF NOT EXISTS provider_state(k TEXT PRIMARY KEY, v TEXT);
    CREATE TABLE IF NOT EXISTS topup_state(id TEXT PRIMARY KEY, url TEXT, status TEXT, detail TEXT, final TEXT, checked INTEGER)`);
  const custom = id => { const r = db.prepare('SELECT v FROM settings WHERE k=?').get('topup:' + id); return r ? r.v : null; };
  const urlOf = id => custom(id) || DEF[id].url;
  const stateOf = id => db.prepare('SELECT * FROM topup_state WHERE id=?').get(id);
  async function probe(url, hosts) {
    let cur = url, status = 0, last = '';
    for (let hop = 0; hop < 6; hop++) {
      const x = await sf.check(cur), c = new AbortController(), tm = setTimeout(() => c.abort(), 20000);
      try {
        const r = await fetch(x, { signal: c.signal, redirect: 'manual', headers: { 'user-agent': 'HotelAI-TopupLinkCheck/1.0 (weekly)', accept: 'text/html' } });
        status = r.status; last = x.toString();
        if (r.status >= 300 && r.status < 400 && r.headers.get('location')) { cur = new URL(r.headers.get('location'), x).toString(); if (!hostOk(new URL(cur).hostname, hosts) && !(process.env.WATCH_ALLOW_LOCAL === '1')) return { status: 'broken', detail: 'přesměrování mimo web dodavatele: ' + new URL(cur).hostname, final: cur }; continue; }
        const txt = (await r.text()).slice(0, 400000);
        const host = x.hostname;
        if (!hostOk(host, hosts) && process.env.WATCH_ALLOW_LOCAL !== '1') return { status: 'broken', detail: 'adresa nepatří dodavateli: ' + host, final: last };
        if (r.status === 404 || r.status === 410 || r.status >= 500) return { status: 'broken', detail: 'HTTP ' + r.status, final: last };
        const login = /(login|signin|sign-in|auth|accounts\.google)/i.test(x.pathname + x.hostname) || r.status === 401 || r.status === 403;
        if (login) return { status: 'login', detail: 'vede na přihlášení u dodavatele (obsah za přihlášením nelze ověřit)', final: last };
        if (r.ok && BILL.test(txt.replace(/<[^>]+>/g, ' '))) return { status: 'ok', detail: 'stránka odpovídá a obsahuje platební/kreditní text', final: last };
        if (r.ok) return { status: 'login', detail: 'stránka odpovídá (SPA bez čitelného obsahu, ověřte ručně)', final: last };
        return { status: 'broken', detail: 'HTTP ' + r.status, final: last };
      } finally { clearTimeout(tm); }
    }
    return { status: 'broken', detail: 'příliš mnoho přesměrování', final: last };
  }
  async function checkAll() {
    const problems = [];
    for (const id of Object.keys(DEF)) {
      const url = urlOf(id), prev = stateOf(id); let r;
      try { r = await probe(url, DEF[id].hosts); } catch (e) { r = { status: 'broken', detail: String(e.name === 'AbortError' ? 'timeout' : e.message).slice(0, 160), final: '' }; }
      db.prepare('INSERT INTO topup_state(id,url,status,detail,final,checked) VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET url=excluded.url,status=excluded.status,detail=excluded.detail,final=excluded.final,checked=excluded.checked').run(id, url, r.status, r.detail, r.final, now());
      if (r.status === 'broken') problems.push(`• ${DEF[id].label}: ${url}\n    ${r.detail}\n    záložní adresa: ${DEF[id].alt}`);
    }
    const to = env.OWNER_EMAIL || env.SUPPORT_EMAIL;
    if (problems.length && to) await sendMail(to, '[Doplnění kreditu] Týdenní kontrola odkazů: odkaz nefunguje', `Dobrý den,\n\nodkaz, který aplikace ukazuje při nedostatku prostředků u modelu, přestal vést na stránku doplnění:\n\n${problems.join('\n\n')}\n\nOpravte adresu v administraci (záložka Dodavatelé → Odkazy na doplnění kreditu). Do opravy aplikace u odkazu upozorní, že jej nelze ověřit.\n`).catch(() => {});
    db.prepare("INSERT INTO provider_state(k,v) VALUES('topupRun',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v").run(JSON.stringify({ at: now() }));
    return { problems: problems.length };
  }
  // public, no secrets: id, label, url, status (broken -> the app shows a warning)
  app.get('/api/topup', (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json(Object.fromEntries(Object.keys(DEF).map(id => { const s = stateOf(id); return [id, { label: DEF[id].label, url: urlOf(id), status: s && s.url === urlOf(id) ? s.status : 'unchecked' }]; })));
  });
  app.get('/api/admin/providers/topup/list', admin, (req, res) => {
    const last = db.prepare("SELECT v FROM provider_state WHERE k='topupRun'").get();
    res.json({ items: Object.keys(DEF).map(id => ({ id, label: DEF[id].label, url: urlOf(id), default: DEF[id].url, alt: DEF[id].alt, state: stateOf(id) || null })), lastRun: last ? JSON.parse(last.v).at : null });
  });
  app.put('/api/admin/providers/topup/:id/urls', admin, json, (req, res) => {
    const id = req.params.id; if (!DEF[id]) return res.status(404).json({ error: 'Neznámý dodavatel' });
    const u = String((req.body.urls || [])[0] || '').trim(); let x; try { x = new URL(u); } catch (e) { return res.status(400).json({ error: 'Neplatná adresa.' }); }
    if (x.protocol !== 'https:' || !hostOk(x.hostname, DEF[id].hosts)) return res.status(400).json({ error: 'Povolena je jen adresa https:// na webu dodavatele (' + DEF[id].hosts.join(', ') + ').' });
    db.prepare('INSERT INTO settings(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').run('topup:' + id, u); res.json({ ok: true, urls: [u] });
  });
  app.post('/api/admin/providers/topup/check', admin, json, async (req, res) => { try { res.json(await checkAll()); } catch (e) { res.status(500).json({ error: e.message }); } });
  const tick = () => { const r = db.prepare("SELECT v FROM provider_state WHERE k='topupRun'").get(), at = r ? JSON.parse(r.v).at : 0; if (now() - at >= WEEK) checkAll().catch(e => console.error('topup check', e.message)); };
  setTimeout(tick, 90e3).unref(); setInterval(tick, 3600e3).unref();
  return { checkAll, DEF };
};
