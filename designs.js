'use strict';
// Design versions: the app ships "aurora" (current) and "classic" (original). Once a quarter this module reads public design-trend articles,
// scores a catalogue of design presets against the keywords it finds and, when another preset clearly fits the trend better, creates a PROPOSAL:
// a mockup is e-mailed to the administrators and nothing changes for anyone until an administrator confirms it in /admin (Design).
// Published versions stay available to every user in the design drop-down of the app, so any earlier version can be switched back to.
const QUARTER = 91 * 24 * 3600e3;
const DEFAULT_SOURCES = ['https://trends.daisyui.com/ui-design-trends-2026/', 'https://abp.io/community/articles/ui-ux-trends-that-will-shape-2026-bx4c2kow', 'https://bubble.io/blog/web-design-trends/', 'https://uxpilot.ai/blogs/product-design-trends'];
// keyword groups -> tags; a preset lists the tags it embodies
const TAGS = {
  glass: /glassmorphism|liquid glass|frosted/gi, bento: /bento/gi, typefirst: /type-first|kinetic typography|oversized (?:type|typography)|variable font/gi,
  editorial: /editorial/gi, biophilic: /biophilic|organic (?:shapes|colou?rs|design)|earthy|nature-inspired|natural (?:palette|colou?rs)/gi, chrome: /chrome|liquid metal|metallic/gi,
  dense: /data-dense|utilitarian|information-dense|dense dashboard/gi, a11y: /accessib|wcag|contrast/gi, spatial: /spatial|depth|3d/gi, calm: /calm|minimal|quiet|soft/gi };
const T = (o) => o; // token helper
const PRESETS = {
  aurora: { name: 'Aurora', tags: ['glass', 'bento', 'typefirst', 'spatial'], builtin: true },
  'nordic-calm': { name: 'Nordic Calm', tags: ['biophilic', 'calm', 'a11y'], radius: 22, font: 'rounded', notes: 'Natural greens and warm neutrals, calm surfaces, high readability.',
    tokens: { dark: T({ '--bg': '#0b1210', '--bg2': '#101a17', '--card': '#121e1a', '--card2': '#182720', '--line': '#223630', '--line2': '#30493f', '--ink': '#eaf4ee', '--mut': '#9db8aa', '--dim': '#6d8a7b', '--acc': '#7fd6a4', '--onacc': '#08120d', '--ok': '#7fd6a4', '--bad': '#ff9a8a', '--s0': '#7fd6a4', '--s1': '#e8c97a', '--s2': '#8cc4e8', '--s3': '#d9a0c8', '--s4': '#4f6b5e', '--heat': '127,214,164', '--glow': '#143026', '--topbg': 'rgba(11,18,16,.75)', '--input': '#0d1613', '--track': '#1b2c26' }),
      light: T({ '--bg': '#f2f5ef', '--bg2': '#e9eee5', '--card': '#fbfdf9', '--card2': '#f4f8f1', '--line': '#dbe3d4', '--line2': '#c3d0b9', '--ink': '#16231b', '--mut': '#566a5d', '--dim': '#869a8c', '--acc': '#2f7d57', '--onacc': '#ffffff', '--ok': '#2f7d57', '--bad': '#c4452f', '--s0': '#2f7d57', '--s1': '#b8872a', '--s2': '#3f87b5', '--s3': '#a8588f', '--s4': '#b5c3b0', '--heat': '47,125,87', '--glow': '#dcebd9', '--topbg': 'rgba(242,245,239,.8)', '--input': '#ffffff', '--track': '#dde6d6' }) } },
  'editorial-serif': { name: 'Editorial', tags: ['editorial', 'typefirst', 'calm'], radius: 10, font: 'serif', notes: 'Magazine-style type-first layout with a serif voice and sharp cards.',
    tokens: { dark: T({ '--bg': '#0f0e0c', '--bg2': '#161411', '--card': '#1a1814', '--card2': '#211e19', '--line': '#2e2a23', '--line2': '#433d32', '--ink': '#f4efe4', '--mut': '#b0a793', '--dim': '#7d7564', '--acc': '#f0a35e', '--onacc': '#140d05', '--ok': '#9bd28b', '--bad': '#ff8f7a', '--s0': '#f0a35e', '--s1': '#e6d9b8', '--s2': '#b79b7a', '--s3': '#8a7c66', '--s4': '#4a4235', '--heat': '240,163,94', '--glow': '#2a2014', '--topbg': 'rgba(15,14,12,.8)', '--input': '#12100d', '--track': '#27231c' }),
      light: T({ '--bg': '#faf6ee', '--bg2': '#f3ede0', '--card': '#fffdf8', '--card2': '#faf5ea', '--line': '#e6dcc6', '--line2': '#d2c5a8', '--ink': '#1b1610', '--mut': '#6b604c', '--dim': '#9a8f78', '--acc': '#b5561a', '--onacc': '#ffffff', '--ok': '#3f7d3a', '--bad': '#b8341f', '--s0': '#b5561a', '--s1': '#5b4a2b', '--s2': '#8a6d4a', '--s3': '#b8a88a', '--s4': '#d9cdb2', '--heat': '181,86,26', '--glow': '#f5e6cf', '--topbg': 'rgba(250,246,238,.85)', '--input': '#ffffff', '--track': '#ece3cf' }) } },
  'chrome-night': { name: 'Chrome Night', tags: ['chrome', 'spatial', 'glass'], radius: 28, font: 'system', notes: 'Cool metallic surfaces and soft depth for a premium, technical feel.',
    tokens: { dark: T({ '--bg': '#08090b', '--bg2': '#0e1013', '--card': '#12151a', '--card2': '#1a1e25', '--line': '#262b34', '--line2': '#3a414d', '--ink': '#f1f4f8', '--mut': '#a3acba', '--dim': '#6e7788', '--acc': '#c7d2e6', '--onacc': '#0a0c10', '--ok': '#7ce0c3', '--bad': '#ff8f9f', '--s0': '#c7d2e6', '--s1': '#7ce0c3', '--s2': '#9aa8ff', '--s3': '#e6b980', '--s4': '#50596a', '--heat': '199,210,230', '--glow': '#1b2230', '--topbg': 'rgba(8,9,11,.72)', '--input': '#0b0d10', '--track': '#1c2028' }),
      light: T({ '--bg': '#eef0f4', '--bg2': '#e5e8ee', '--card': '#fbfcfe', '--card2': '#f2f4f8', '--line': '#d9dde6', '--line2': '#bfc6d4', '--ink': '#12161d', '--mut': '#566073', '--dim': '#8791a4', '--acc': '#3a4a6b', '--onacc': '#ffffff', '--ok': '#12806a', '--bad': '#c93a52', '--s0': '#3a4a6b', '--s1': '#12806a', '--s2': '#5560c4', '--s3': '#b57b2e', '--s4': '#c3c9d6', '--heat': '58,74,107', '--glow': '#dde3ef', '--topbg': 'rgba(238,240,244,.78)', '--input': '#ffffff', '--track': '#dfe3ec' }) } },
  'high-clarity': { name: 'High Clarity', tags: ['dense', 'a11y', 'calm'], radius: 12, font: 'system', notes: 'Compact, high-contrast, information-dense layout for expert, daily use.',
    tokens: { dark: T({ '--bg': '#000000', '--bg2': '#0a0a0a', '--card': '#101010', '--card2': '#171717', '--line': '#2a2a2a', '--line2': '#444444', '--ink': '#ffffff', '--mut': '#c2c2c2', '--dim': '#8c8c8c', '--acc': '#ffd34d', '--onacc': '#000000', '--ok': '#4de8a0', '--bad': '#ff7066', '--s0': '#ffd34d', '--s1': '#5cc8ff', '--s2': '#ff8ad8', '--s3': '#9af27a', '--s4': '#666666', '--heat': '255,211,77', '--glow': '#1a1a1a', '--topbg': 'rgba(0,0,0,.9)', '--input': '#000000', '--track': '#242424' }),
      light: T({ '--bg': '#ffffff', '--bg2': '#f4f4f4', '--card': '#ffffff', '--card2': '#fafafa', '--line': '#d0d0d0', '--line2': '#999999', '--ink': '#000000', '--mut': '#3d3d3d', '--dim': '#6b6b6b', '--acc': '#0b4fd6', '--onacc': '#ffffff', '--ok': '#0a7a4a', '--bad': '#c4271a', '--s0': '#0b4fd6', '--s1': '#b35a00', '--s2': '#9b2fa8', '--s3': '#2a7a1f', '--s4': '#bdbdbd', '--heat': '11,79,214', '--glow': '#eaf0ff', '--topbg': 'rgba(255,255,255,.92)', '--input': '#ffffff', '--track': '#e6e6e6' }) } } };
const TOKEN_OK = /^(#[0-9a-fA-F]{3,8}|rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*(,\s*[\d.]+\s*)?\)|\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3})$/;
const FONTS = { system: '"Inter Tight","SF Pro Display","Segoe UI Variable Display",Inter,ui-sans-serif,system-ui,sans-serif', serif: '"Iowan Old Style","Palatino Linotype",Georgia,serif', mono: 'ui-monospace,SFMono-Regular,Menlo,Consolas,monospace', rounded: 'ui-rounded,"SF Pro Rounded",Nunito,"Segoe UI",system-ui,sans-serif' };
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function mockupHtml(p, label) {
  const css = (o) => Object.entries(o).filter(([k, v]) => TOKEN_OK.test(v)).map(([k, v]) => `${k}:${v}`).join(';'), r = p.radius || 24, f = FONTS[p.font] || FONTS.system;
  const bars = [['Hotel Lumière', 62], ['Competitor A', 48], ['Competitor B', 35], ['Competitor C', 21]];
  return `<!doctype html><html lang="cs"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Mockup: ${esc(p.name)}</title><style>
:root{${css(p.tokens.dark)};--r:${r}px;font-family:${f}}@media(prefers-color-scheme:light){:root{${css(p.tokens.light)}}}
*{box-sizing:border-box}body{margin:0;background:radial-gradient(800px 420px at 10% -10%,rgba(var(--heat),.22),transparent 60%),var(--bg);color:var(--ink);font-size:14px;line-height:1.5}
.ban{background:#b3261e;color:#fff;text-align:center;padding:6px;font:600 12px system-ui}.top{display:flex;gap:14px;align-items:center;padding:12px 24px;border-bottom:1px solid rgba(var(--heat),.15);background:var(--topbg)}
.tabs{display:flex;gap:4px;background:rgba(var(--heat),.08);border:1px solid rgba(var(--heat),.18);border-radius:99px;padding:4px}.tabs b{padding:6px 14px;border-radius:99px;font-size:13px;color:var(--mut);font-weight:600}.tabs b.on{background:rgba(var(--heat),.25);color:var(--ink)}
main{max-width:1000px;margin:0 auto;padding:26px 20px}h1{font-size:40px;letter-spacing:-.03em;margin:0 0 4px;line-height:1.05}p.s{color:var(--mut);margin:0 0 20px}
.g{display:grid;gap:14px;grid-template-columns:repeat(auto-fit,minmax(200px,1fr))}.c{background:linear-gradient(160deg,var(--card2),var(--card));border:1px solid rgba(var(--heat),.18);border-radius:var(--r);padding:20px}
.k b{display:block;font-size:34px;letter-spacing:-.03em}.k span{color:var(--mut);font-size:12px}.row{display:grid;grid-template-columns:130px 1fr 44px;gap:10px;align-items:center;margin:10px 0}.t{height:12px;background:var(--track);border-radius:99px;overflow:hidden}.t i{display:block;height:100%;border-radius:99px;background:linear-gradient(90deg,var(--s0),var(--s1))}
.btn{display:inline-block;background:var(--acc);color:var(--onacc);padding:10px 20px;border-radius:99px;font-weight:700;margin-top:10px}.card2{margin-top:14px}</style></head><body>
<div class="ban">MOCKUP návrhu designu: ${esc(label)}. Nejde o živou aplikaci, nic zatím nebylo změněno.</div>
<div class="top"><b>Hotel AI Visibility</b><div class="tabs"><b class="on">Setup</b><b>Mentions</b><b>Perception</b><b>History &amp; report</b></div></div>
<main><h1>AI Visibility Report</h1><p class="s">How ChatGPT, Gemini, Perplexity and Claude recommend your hotel.</p>
<div class="g"><div class="c k"><b>62 %</b><span>Visibility</span></div><div class="c k"><b>2.1</b><span>Average position</span></div><div class="c k"><b>38 %</b><span>Site cited</span></div></div>
<div class="c card2"><h3 style="margin:0 0 8px">You vs your competitors</h3>${bars.map(([n, v]) => `<div class="row"><span>${n}</span><div class="t"><i style="width:${v}%"></i></div><b>${v}%</b></div>`).join('')}<span class="btn">Run scan</span></div></main></body></html>`;
}
module.exports = function init({ app, db, env, admin, json, sendMail, now, BASE }) {
  db.exec(`CREATE TABLE IF NOT EXISTS design_versions(id INTEGER PRIMARY KEY AUTOINCREMENT, preset TEXT, name TEXT, date TEXT, notes TEXT, tokens TEXT, radius INTEGER, font TEXT, status TEXT, mockup TEXT, evidence TEXT, created INTEGER, decided_by TEXT, decided_at INTEGER);
    CREATE TABLE IF NOT EXISTS design_state(k TEXT PRIMARY KEY, v TEXT);`);
  const gs = k => { const r = db.prepare('SELECT v FROM design_state WHERE k=?').get(k); return r ? JSON.parse(r.v) : null; }, ss = (k, v) => db.prepare('INSERT INTO design_state(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').run(k, JSON.stringify(v));
  const sources = () => gs('sources') || DEFAULT_SOURCES, current = () => gs('default') || 'aurora';
  const okUrl = u => { try { const x = new URL(u); if (process.env.DESIGN_ALLOW_LOCAL === '1' && /^(localhost|127\.0\.0\.1)$/.test(x.hostname)) return true; if (x.protocol !== 'https:') return false; const h = x.hostname; return !/^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|0\.|\[)/.test(h) && !/\.(local|internal)$/.test(h); } catch { return false; } };
  const quarter = d => `${d.getFullYear()}-Q${Math.floor(d.getMonth() / 3) + 1}`;
  async function fetchText(url) { return (await require('./safefetch').fetchText(url, { headers: { 'user-agent': 'HotelAI-DesignWatch/1.0' } })).replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' '); }
  async function check({ force } = {}) {
    const counts = Object.fromEntries(Object.keys(TAGS).map(k => [k, 0])), errs = [], used = [];
    for (const u of sources()) { try { const t = await fetchText(u); used.push(u); for (const [k, re] of Object.entries(TAGS)) counts[k] += (t.match(re) || []).length; } catch (e) { errs.push(u + ': ' + e.message); } }
    const total = Object.values(counts).reduce((a, b) => a + b, 0), cur = current();
    const score = id => PRESETS[id].tags.reduce((a, t) => a + Math.sqrt(counts[t] || 0), 0);
    const rejected = new Set(db.prepare("SELECT preset FROM design_versions WHERE status='rejected' AND created>?").all(now() - 2 * QUARTER).map(r => r.preset));
    const open = db.prepare("SELECT 1 FROM design_versions WHERE status='proposed'").get();
    const published = new Set(db.prepare("SELECT preset FROM design_versions WHERE status='published'").all().map(r => r.preset).concat(['aurora']));
    const curPreset = (db.prepare('SELECT preset FROM design_versions WHERE id=?').get(Number(String(cur).replace('srv-', ''))) || {}).preset || 'aurora';
    const ranked = Object.keys(PRESETS).map(id => ({ id, score: +score(id).toFixed(2) })).sort((a, b) => b.score - a.score);
    const best = ranked.find(r => r.id !== curPreset && !published.has(r.id) && !rejected.has(r.id));
    const res = { at: now(), used: used.length, errors: errs, counts, ranked, current: curPreset, proposed: null, reason: '' };
    if (!used.length) res.reason = 'Žádný zdroj nebyl dostupný.';
    else if (open) res.reason = 'Už čeká jeden návrh na potvrzení.';
    else if (!best) res.reason = 'Všechny dostupné předvolby už jsou publikované nebo nedávno zamítnuté.';
    else if (total < 5 && !force) res.reason = 'Zdroje obsahují málo signálů (' + total + ').';
    else if (best.score < score(curPreset) * 1.25 + 0.01 && !force) res.reason = 'Současný design stále odpovídá trendům dobře (skóre ' + score(curPreset).toFixed(1) + ' proti ' + best.score + ').';
    else {
      const P = PRESETS[best.id], d = new Date(), label = `${P.name} ${quarter(d)}`;
      const ev = { counts, ranked, current: curPreset, sources: used };
      const r = db.prepare("INSERT INTO design_versions(preset,name,date,notes,tokens,radius,font,status,mockup,evidence,created) VALUES(?,?,?,?,?,?,?,?,?,?,?)").run(best.id, label, d.toISOString().slice(0, 10), P.notes, JSON.stringify(P.tokens), P.radius, P.font, 'proposed', mockupHtml(P, label), JSON.stringify(ev), now());
      res.proposed = { id: r.lastInsertRowid, name: label };
      const to = db.prepare("SELECT email FROM admins WHERE COALESCE(role,'admin')='admin' AND COALESCE(disabled,0)=0").all().map(x => x.email), top = Object.entries(counts).sort((a, b) => b[1] - a[1]).filter(x => x[1]).slice(0, 6).map(([k, v]) => `${k} (${v}×)`).join(', ');
      const text = `Dobrý den,\n\nčtvrtletní kontrola designu doporučuje změnu vzhledu aplikace.\n\nNávrh: ${label}\nPopis: ${P.notes}\nSoučasný základ: ${curPreset}\nNejčastější témata ve sledovaných zdrojích: ${top || 'žádná'}\nSkóre předvoleb: ${ranked.map(x => x.id + ' ' + x.score).join(', ')}\n\nV příloze je náhled (mockup) nového rozhraní. Nic se zatím nezměnilo: změnu potvrdíte nebo zamítnete v administraci (${BASE}/admin, záložka Design). Po potvrzení bude nový design k dispozici všem v nabídce Design v aplikaci a původní verze zůstanou v seznamu, takže se k nim lze kdykoli vrátit.\n\nKontrola čte jen veřejné články o trendech a počítá klíčová slova; je to doporučení, o změně rozhodujete vy.`;
      for (const a of to) await sendMail(a, `[Design] Návrh nového vzhledu: ${label}`, text, { attachments: [{ filename: `mockup-${best.id}.html`, content: mockupHtml(P, label), contentType: 'text/html; charset=utf-8' }] });
      res.mailed = to.length;
    }
    ss('lastRun', res); return res;
  }
  // ---------- public: published versions ----------
  app.get('/api/designs', (req, res) => {
    res.set('Cache-Control', 'no-store');
    const rows = db.prepare("SELECT id,name,date,notes,tokens,radius,font FROM design_versions WHERE status='published' ORDER BY id").all();
    res.json({ default: current(), designs: rows.map(r => ({ id: 'srv-' + r.id, name: r.name, date: r.date, notes: r.notes, tokens: JSON.parse(r.tokens), radius: r.radius, font: r.font })) });
  });
  // ---------- admin ----------
  const only = (req, res, next) => req.role === 'admin' ? next() : res.status(403).json({ error: 'Jen pro administrátora.' });
  app.get('/api/admin/designs', admin, only, (req, res) => res.json({
    default: current(), sources: sources(), lastRun: gs('lastRun'), nextRun: (gs('lastRun') || { at: now() }).at + QUARTER,
    builtin: [{ id: 'aurora', name: 'Aurora 2026-Q4', date: '2026-12-04' }, { id: 'classic', name: 'Classic (původní)', date: '2026-11-01' }],
    versions: db.prepare('SELECT id,preset,name,date,notes,status,mockup,evidence,created,decided_by,decided_at FROM design_versions ORDER BY id DESC').all().map(r => ({ ...r, evidence: JSON.parse(r.evidence || '{}'), mockup: r.status === 'proposed' ? r.mockup : undefined })) }));
  app.get('/api/admin/designs/:id/mockup', admin, only, (req, res) => { const r = db.prepare('SELECT mockup FROM design_versions WHERE id=?').get(Number(req.params.id)); if (!r) return res.status(404).end(); res.set('Content-Type', 'text/html; charset=utf-8').set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox").send(r.mockup); });
  app.post('/api/admin/designs/check', admin, only, json, async (req, res) => { try { res.json(await check({ force: !!(req.body && req.body.force) })); } catch (e) { res.status(500).json({ error: e.message }); } });
  app.post('/api/admin/designs/:id/approve', admin, only, json, (req, res) => {
    const r = db.prepare("UPDATE design_versions SET status='published',decided_by=?,decided_at=? WHERE id=? AND status='proposed'").run(req.admin.email, now(), Number(req.params.id));
    if (!r.changes) return res.status(404).json({ error: 'Návrh nenalezen nebo už byl vyřízen.' });
    if (req.body && req.body.makeDefault) ss('default', 'srv-' + Number(req.params.id)); res.json({ ok: true });
  });
  app.post('/api/admin/designs/:id/reject', admin, only, json, (req, res) => { const r = db.prepare("UPDATE design_versions SET status='rejected',decided_by=?,decided_at=? WHERE id=? AND status='proposed'").run(req.admin.email, now(), Number(req.params.id)); res.status(r.changes ? 200 : 404).json(r.changes ? { ok: true } : { error: 'Návrh nenalezen.' }); });
  app.put('/api/admin/designs/default', admin, only, json, (req, res) => {
    const id = String((req.body && req.body.id) || ''), ok = id === 'aurora' || id === 'classic' || (/^srv-\d+$/.test(id) && db.prepare("SELECT 1 FROM design_versions WHERE id=? AND status='published'").get(Number(id.slice(4))));
    if (!ok) return res.status(400).json({ error: 'Neznámá nebo nepublikovaná verze.' }); ss('default', id); res.json({ ok: true });
  });
  app.put('/api/admin/designs/sources', admin, only, json, (req, res) => {
    const u = (Array.isArray(req.body && req.body.sources) ? req.body.sources : []).map(x => String(x).trim()).filter(Boolean).slice(0, 8);
    if (!u.length || !u.every(okUrl)) return res.status(400).json({ error: 'Zadejte 1 až 8 veřejných adres https://.' }); ss('sources', u); res.json({ ok: true });
  });
  // quarterly schedule: hourly tick, runs when the last run is older than ~3 months (the first run happens one quarter after install)
  if (!gs('lastRun')) ss('lastRun', { at: now(), note: 'installed' });
  const tick = () => { const l = gs('lastRun'); if (l && now() - l.at >= QUARTER) check().catch(e => console.error('design check', e.message)); };
  setInterval(tick, 3600e3).unref();
  return { check, mockupHtml, PRESETS };
};
