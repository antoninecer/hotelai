'use strict';
// Administrators sign in with e-mail + password (session cookie, no shared token). The first password is generated and
// e-mailed (scripts/create-admin.js), valid 72 h, and must be changed at first sign-in. Changing the e-mail needs the password.
const crypto = require('node:crypto');
module.exports = function init({ app, db, env, encrypt, decrypt, b32enc, verifyTotp, sendMail, sha, hashPw, checkPw, limit, csrf, json, now, SECURE, BASE }) {
  db.exec(`CREATE TABLE IF NOT EXISTS admins(id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT UNIQUE NOT NULL, pass_hash TEXT NOT NULL, must_change INTEGER DEFAULT 1, initial_expires INTEGER, created_at INTEGER, last_login INTEGER);
    CREATE TABLE IF NOT EXISTS admin_sessions(token_hash TEXT PRIMARY KEY, admin_id INTEGER NOT NULL, expires INTEGER NOT NULL, created INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS admin_invites(token_hash TEXT PRIMARY KEY, email TEXT NOT NULL, role TEXT NOT NULL, created_by TEXT, created INTEGER, expires INTEGER, used INTEGER DEFAULT 0);
    CREATE TABLE IF NOT EXISTS change_requests(id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER, admin_id INTEGER, email TEXT, method TEXT, path TEXT, payload TEXT, summary TEXT, status TEXT DEFAULT 'pending', decided_by TEXT, decided_at INTEGER, note TEXT, result TEXT);
    CREATE TABLE IF NOT EXISTS admin_audit(id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER, actor TEXT, action TEXT, detail TEXT);`);
  try { db.exec("ALTER TABLE admins ADD COLUMN role TEXT DEFAULT 'admin'"); } catch {}
  try { db.exec("ALTER TABLE admins ADD COLUMN disabled INTEGER DEFAULT 0"); } catch {}
  for (const c of ['totp_secret TEXT', 'totp_pending TEXT', 'totp_enabled INTEGER DEFAULT 0', 'totp_last INTEGER DEFAULT 0']) { try { db.exec('ALTER TABLE admins ADD COLUMN ' + c); } catch {} }
  const need2fa = a => env.ADMIN_REQUIRE_2FA !== '0' && !a.totp_enabled;   // 2FA is mandatory for every administrator unless explicitly switched off
  const audit = (actor, action, detail) => db.prepare('INSERT INTO admin_audit(at,actor,action,detail) VALUES(?,?,?,?)').run(now(), actor, action, String(detail || '').slice(0, 400));
  // Roles (RBAC, least privilege). Permissions: read, print, propose (change request), approve, users (manage users and invitations).
  const ROLES = {
    admin:  { label: 'Administrator', perms: ['read', 'print', 'propose', 'approve', 'users', 'write'] },
    editor: { label: 'Editor (moderator)', perms: ['read', 'print', 'propose'] },
    viewer: { label: 'Viewer (read-only)', perms: ['read', 'print'] } };
  const validEmail = e => { e = String(e || '').trim().toLowerCase(); return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e) && e.length <= 200 ? e : null; };
  const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  const genPw = () => Array.from({ length: 16 }, () => ALPHA[crypto.randomInt(ALPHA.length)]).join('');
  const SESSION_H = 8, INITIAL_H = 72;
  const tokOf = req => (/(?:^|;\s*)asid=([a-f0-9]{64})/.exec(req.headers.cookie || '') || [])[1];
  const current = req => { const t = tokOf(req); if (!t) return null; return db.prepare('SELECT a.* FROM admin_sessions s JOIN admins a ON a.id=s.admin_id WHERE s.token_hash=? AND s.expires>? AND COALESCE(a.disabled,0)=0').get(sha(t), now()) || null; };
  const cookie = (res, v, age) => res.append('Set-Cookie', `asid=${v}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${age}${SECURE ? '; Secure' : ''}`);
  const SELF = /^\/api\/admin\/(me|password|email|logout|2fa\/(setup|enable|disable))$/;
  const READ = { viewer: /^\/api\/admin\/(overview|params|prices|providers)$/, editor: /^\/api\/admin\/(overview|params|prices|providers|requests)$/ };
  const PROPOSE = [['PUT', /^\/api\/admin\/params$/], ['PUT', /^\/api\/admin\/prices$/], ['PUT', /^\/api\/admin\/providers\/[a-z]+\/[a-z0-9_-]+\/urls$/]];
  const forbid = (res, role) => res.status(403).json({ error: `Nemáte oprávnění (role: ${(ROLES[role] || {}).label || role}).`, role });
  function summarize(path, body) {
    const PARAMS = (() => { try { return require('./admin').PARAMS; } catch { return []; } })(), by = Object.fromEntries(PARAMS.map(p => [p.key, p]));
    if (/params$/.test(path)) return Object.entries(body || {}).map(([k, v]) => { const p = by[k]; return `${p ? p.label : k}: ${p && p.type === 'secret' ? (v === '' ? '(smazat)' : '(tajná hodnota)') : JSON.stringify(String(v)).slice(0, 120)}`; }).join('\n');
    if (/prices$/.test(path)) return Object.entries(body || {}).map(([k, v]) => `${k}: ${String(v).slice(0, 80)}`).join('\n');
    return path.replace('/api/admin/providers/', 'Sledované adresy ').replace(/\/urls$/, '') + ':\n' + ((body && body.urls) || []).join('\n');
  }
  const mw = (req, res, next) => {
    const a = current(req); if (!a) return res.status(401).json({ error: 'Unauthorized' });
    if (req.method !== 'GET' && req.get('x-requested-with') !== 'fetch') return res.status(403).json({ error: 'Forbidden' });
    if (a.must_change && !/^\/api\/admin\/(me|password|logout)$/.test(req.path)) return res.status(403).json({ error: 'Nejdřív změňte úvodní heslo.', mustChange: true });
    if (need2fa(a) && !/^\/api\/admin\/(me|password|logout|2fa\/(setup|enable))$/.test(req.path)) return res.status(403).json({ error: 'Nejdřív zapněte dvoufázové ověření.', mustSetup2fa: true });
    req.admin = a; const role = a.role || 'admin'; req.role = role;
    if (role === 'admin' || SELF.test(req.path)) return next();
    if (req.method === 'GET') return READ[role] && READ[role].test(req.path) ? next() : forbid(res, role);
    if (role === 'editor' && PROPOSE.some(([m, re]) => m === req.method && re.test(req.path))) {
      return json(req, res, () => {   // maker-checker: the change is stored and applied only after an administrator approves it
        const body = req.body || {}, r = db.prepare('INSERT INTO change_requests(at,admin_id,email,method,path,payload,summary) VALUES(?,?,?,?,?,?,?)').run(now(), a.id, a.email, req.method, req.path, encrypt('1' + JSON.stringify(body)), summarize(req.path, body));
        audit(a.email, 'request.create', `#${r.lastInsertRowid} ${req.path}`);
        for (const x of db.prepare("SELECT email FROM admins WHERE role='admin' AND COALESCE(disabled,0)=0").all()) sendMail(x.email, 'Žádost o schválení změny nastavení', `Editor ${a.email} navrhl změnu nastavení (žádost č. ${r.lastInsertRowid}):\n\n${summarize(req.path, body)}\n\nSchvalte nebo zamítněte v administraci: ${BASE}/admin (Žádosti o změnu).`);
        res.status(202).json({ pending: true, id: r.lastInsertRowid });
      });
    }
    return forbid(res, role);
  };
  const fails = new Map();   // email -> {n, until}
  app.post('/api/admin/login', json, csrf, limit('adminlogin', 20, 15 * 60e3), (req, res) => {
    const email = validEmail(req.body && req.body.email), pw = String((req.body && req.body.password) || '');
    const f = fails.get(email) || { n: 0, until: 0 };
    if (f.until > Date.now()) return res.status(429).json({ error: 'Příliš mnoho pokusů. Zkuste to za 15 minut.' });
    const a = email && db.prepare('SELECT * FROM admins WHERE email=? AND COALESCE(disabled,0)=0').get(email);
    const ok = checkPw(pw, a && a.pass_hash);
    let step = null;
    if (a && ok && a.totp_enabled) {
      const code = String((req.body && req.body.code) || '').trim();
      if (!code) return res.json({ need2fa: true });
      step = verifyTotp(Buffer.from(decrypt(a.totp_secret), 'hex'), code, a.totp_last || 0);
      if (step === null) { f.n++; if (f.n >= 5) { f.n = 0; f.until = Date.now() + 15 * 60e3; } fails.set(email, f); return res.status(401).json({ error: 'Neplatný kód z aplikace.', need2fa: true }); }
      db.prepare('UPDATE admins SET totp_last=? WHERE id=?').run(step, a.id);
    }
    if (!a || !ok) { f.n++; if (f.n >= 5) { f.n = 0; f.until = Date.now() + 15 * 60e3; } fails.set(email, f); return res.status(401).json({ error: 'Neplatné přihlašovací údaje.' }); }
    if (a.must_change && a.initial_expires && a.initial_expires < now()) return res.status(403).json({ error: 'Úvodní heslo vypršelo (72 hodin). Nechte vygenerovat nové: node --env-file=.env scripts/create-admin.js ' + email + ' --reset' });
    fails.delete(email);
    const tok = crypto.randomBytes(32).toString('hex');
    db.prepare('INSERT INTO admin_sessions(token_hash,admin_id,expires,created) VALUES(?,?,?,?)').run(sha(tok), a.id, now() + SESSION_H * 3600e3, now());
    db.prepare('DELETE FROM admin_sessions WHERE expires<?').run(now());
    db.prepare('UPDATE admins SET last_login=? WHERE id=?').run(now(), a.id);
    cookie(res, tok, SESSION_H * 3600); res.json({ ok: true, mustChange: !!a.must_change });
  });
  app.post('/api/admin/logout', json, csrf, (req, res) => { const t = tokOf(req); if (t) db.prepare('DELETE FROM admin_sessions WHERE token_hash=?').run(sha(t)); cookie(res, '', 0); res.json({ ok: true }); });
  app.get('/api/admin/me', (req, res) => { const a = current(req); if (!a) return res.status(401).json({ error: 'Unauthorized' }); res.set('Cache-Control', 'no-store'); res.json({ mustSetup2fa: need2fa(a), totp: !!a.totp_enabled, email: a.email, role: a.role || 'admin', roleLabel: (ROLES[a.role || 'admin'] || {}).label, perms: (ROLES[a.role || 'admin'] || { perms: [] }).perms, mustChange: !!a.must_change, lastLogin: a.last_login }); });
  app.post('/api/admin/password', json, csrf, mw, (req, res) => {
    const { current: cur, next } = req.body || {};
    if (!checkPw(String(cur || ''), req.admin.pass_hash)) return res.status(400).json({ error: 'Současné heslo nesedí.' });
    const n = String(next || '');
    if (n.length < 12) return res.status(400).json({ error: 'Nové heslo musí mít alespoň 12 znaků.' });
    if (n === String(cur) || /^(.)\1+$/.test(n) || n.toLowerCase().includes(req.admin.email.split('@')[0].toLowerCase())) return res.status(400).json({ error: 'Zvolte jiné heslo (ne stejné, opakující se nebo obsahující část e-mailu).' });
    db.prepare('UPDATE admins SET pass_hash=?, must_change=0, initial_expires=NULL WHERE id=?').run(hashPw(n), req.admin.id);
    db.prepare('DELETE FROM admin_sessions WHERE admin_id=? AND token_hash<>?').run(req.admin.id, sha(tokOf(req)));
    res.json({ ok: true });
  });
  app.post('/api/admin/email', json, csrf, mw, async (req, res) => {
    const { password, email } = req.body || {}, ne = validEmail(email);
    if (!checkPw(String(password || ''), req.admin.pass_hash)) return res.status(400).json({ error: 'Heslo nesedí.' });
    if (!ne) return res.status(400).json({ error: 'Neplatný e-mail.' });
    if (db.prepare('SELECT 1 FROM admins WHERE email=? AND id<>?').get(ne, req.admin.id)) return res.status(409).json({ error: 'Tento e-mail už používá jiný administrátor.' });
    const old = req.admin.email;
    db.prepare('UPDATE admins SET email=? WHERE id=?').run(ne, req.admin.id);
    const msg = `E-mail administrátorského účtu Hotel AI Visibility byl změněn z ${old} na ${ne}. Pokud jste to nebyli vy, kontaktujte správce serveru.`;
    sendMail(old, 'Změna e-mailu administrátora', msg); sendMail(ne, 'Změna e-mailu administrátora', msg);
    res.json({ ok: true, email: ne });
  });
  const mailText = (email, pw) => `Dobrý den,\n\nbyl vám vytvořen přístup do administrace Hotel AI Visibility.\n\nAdresa: ${BASE}/admin\nE-mail: ${email}\nÚvodní heslo: ${pw}\n\nHeslo platí 72 hodin. Při prvním přihlášení si nastavíte vlastní heslo a v záložce „Můj účet“ můžete změnit i e-mail.\nTuto zprávu po přihlášení smažte.\n\nREVPAR s.r.o.`;
  async function create(email, reset) {
    email = validEmail(email); if (!email) throw new Error('Neplatný e-mail.');
    const pw = genPw(), h = hashPw(pw), t = now(), ex = t + INITIAL_H * 3600e3, a = db.prepare('SELECT id FROM admins WHERE email=?').get(email);
    if (a && !reset) throw new Error('Administrátor už existuje (použijte --reset).');
    if (a) { db.prepare('UPDATE admins SET pass_hash=?, must_change=1, initial_expires=? WHERE id=?').run(h, ex, a.id); db.prepare('DELETE FROM admin_sessions WHERE admin_id=?').run(a.id); }
    else db.prepare('INSERT INTO admins(email,pass_hash,must_change,initial_expires,created_at) VALUES(?,?,1,?,?)').run(email, h, ex, t);
    return { email, password: pw, text: mailText(email, pw) };
  }
  // ---------- two-factor authentication (TOTP) for administrators ----------
  app.post('/api/admin/2fa/setup', json, csrf, mw, async (req, res) => {
    if (req.admin.totp_enabled) return res.status(409).json({ error: 'Dvoufázové ověření je už zapnuté.' });
    const secret = crypto.randomBytes(20); db.prepare('UPDATE admins SET totp_pending=? WHERE id=?').run(encrypt(secret.toString('hex')), req.admin.id);
    const uri = `otpauth://totp/${encodeURIComponent('Hotel AI admin:' + req.admin.email)}?secret=${b32enc(secret)}&issuer=${encodeURIComponent('Hotel AI admin')}&digits=6&period=30`;
    let qr = null; try { qr = await require('qrcode').toDataURL(uri, { margin: 1, width: 220 }); } catch {}
    res.json({ secret: b32enc(secret), uri, qr });
  });
  app.post('/api/admin/2fa/enable', json, csrf, mw, (req, res) => {
    if (!req.admin.totp_pending) return res.status(400).json({ error: 'Nejdřív spusťte nastavení.' });
    const st = verifyTotp(Buffer.from(decrypt(req.admin.totp_pending), 'hex'), req.body && req.body.code, 0);
    if (st === null) return res.status(400).json({ error: 'Kód nesedí. Zkontrolujte čas v telefonu a zkuste znovu.' });
    db.prepare('UPDATE admins SET totp_secret=totp_pending, totp_pending=NULL, totp_enabled=1, totp_last=? WHERE id=?').run(st, req.admin.id);
    audit(req.admin.email, '2fa.enable', ''); res.json({ ok: true });
  });
  app.post('/api/admin/2fa/disable', json, csrf, mw, (req, res) => {
    if (!req.admin.totp_enabled) return res.status(400).json({ error: 'Dvoufázové ověření není zapnuté.' });
    if (env.ADMIN_REQUIRE_2FA !== '0') return res.status(400).json({ error: 'Dvoufázové ověření je pro administrátory povinné.' });
    if (!checkPw(String((req.body && req.body.password) || ''), req.admin.pass_hash) || verifyTotp(Buffer.from(decrypt(req.admin.totp_secret), 'hex'), req.body && req.body.code, req.admin.totp_last || 0) === null) return res.status(400).json({ error: 'Heslo nebo kód nesedí.' });
    db.prepare('UPDATE admins SET totp_enabled=0,totp_secret=NULL,totp_pending=NULL WHERE id=?').run(req.admin.id); audit(req.admin.email, '2fa.disable', ''); res.json({ ok: true });
  });
  app.post('/api/admin/users/:id/reset2fa', json, mw, (req, res) => {
    if (req.role !== 'admin') return forbid(res, req.role);
    const u = db.prepare('SELECT email FROM admins WHERE id=?').get(Number(req.params.id)); if (!u) return res.status(404).json({ error: 'Neznámý uživatel.' });
    db.prepare('UPDATE admins SET totp_enabled=0,totp_secret=NULL,totp_pending=NULL WHERE id=?').run(Number(req.params.id)); db.prepare('DELETE FROM admin_sessions WHERE admin_id=?').run(Number(req.params.id));
    audit(req.admin.email, '2fa.reset', u.email); res.json({ ok: true });
  });
  // ---------- users, invitations (unique single-use links), change requests ----------
  const onlyAdmin = (req, res, next) => req.role === 'admin' ? next() : forbid(res, req.role);
  const mkInvite = (email, role, by) => {
    const tok = crypto.randomBytes(32).toString('hex'); db.prepare('DELETE FROM admin_invites WHERE email=? AND used=0').run(email);
    db.prepare('INSERT INTO admin_invites(token_hash,email,role,created_by,created,expires) VALUES(?,?,?,?,?,?)').run(sha(tok), email, role, by, now(), now() + 7 * 24 * 3600e3);
    return `${BASE}/admin/join#${tok}`;
  };
  const inviteMail = (email, role, url) => `Dobrý den,\n\nbyl vám vytvořen přístup do administrace Hotel AI Visibility s rolí: ${ROLES[role].label}.\n\nPro dokončení registrace otevřete tento jedinečný odkaz (platí 7 dní a jen jednou) a nastavte si heslo:\n${url}\n\nOdkaz nikomu nepředávejte. Pokud jste přístup nečekali, ignorujte tuto zprávu.\n`;
  app.get('/api/admin/users', mw, onlyAdmin, (req, res) => res.json({
    roles: Object.entries(ROLES).map(([id, r]) => ({ id, ...r })),
    users: db.prepare('SELECT id,email,COALESCE(totp_enabled,0) totp,COALESCE(role,\'admin\') role,COALESCE(disabled,0) disabled,created_at,last_login FROM admins ORDER BY id').all(),
    invites: db.prepare('SELECT token_hash id,email,role,created_by,created,expires FROM admin_invites WHERE used=0 AND expires>? ORDER BY created DESC').all(now()),
    audit: db.prepare('SELECT at,actor,action,detail FROM admin_audit ORDER BY id DESC LIMIT 60').all() }));
  app.post('/api/admin/invites', json, mw, onlyAdmin, async (req, res) => {
    const email = validEmail(req.body && req.body.email), role = String((req.body && req.body.role) || '');
    if (!email) return res.status(400).json({ error: 'Neplatný e-mail.' }); if (!ROLES[role]) return res.status(400).json({ error: 'Neznámá role.' });
    if (db.prepare('SELECT 1 FROM admins WHERE email=?').get(email)) return res.status(409).json({ error: 'Uživatel s tímto e-mailem už existuje.' });
    const url = mkInvite(email, role, req.admin.email); audit(req.admin.email, 'invite.create', `${email} (${role})`);
    let sent = false; if (req.body.send !== false) { try { await sendMail(email, 'Pozvánka do administrace Hotel AI Visibility', inviteMail(email, role, url)); sent = true; } catch {} }
    res.json({ ok: true, url, email, role, sent, expires: now() + 7 * 24 * 3600e3 });
  });
  app.delete('/api/admin/invites/:id', mw, onlyAdmin, (req, res) => { db.prepare('DELETE FROM admin_invites WHERE token_hash=? AND used=0').run(String(req.params.id)); audit(req.admin.email, 'invite.revoke', ''); res.json({ ok: true }); });
  const lastAdmin = id => !db.prepare("SELECT 1 FROM admins WHERE role='admin' AND COALESCE(disabled,0)=0 AND id<>?").get(id);
  app.put('/api/admin/users/:id', json, mw, onlyAdmin, (req, res) => {
    const u = db.prepare('SELECT * FROM admins WHERE id=?').get(Number(req.params.id)); if (!u) return res.status(404).json({ error: 'Neznámý uživatel.' });
    const role = req.body && req.body.role, dis = req.body && req.body.disabled;
    if (role !== undefined && !ROLES[role]) return res.status(400).json({ error: 'Neznámá role.' });
    if (u.id === req.admin.id) return res.status(400).json({ error: 'Vlastní roli ani přístup nelze měnit. Požádejte jiného administrátora.' });
    if ((role && role !== 'admin' && (u.role || 'admin') === 'admin' && lastAdmin(u.id)) || (dis && lastAdmin(u.id) && (u.role || 'admin') === 'admin')) return res.status(400).json({ error: 'Musí zůstat alespoň jeden aktivní administrátor.' });
    if (role) db.prepare('UPDATE admins SET role=? WHERE id=?').run(role, u.id);
    if (dis !== undefined) { db.prepare('UPDATE admins SET disabled=? WHERE id=?').run(dis ? 1 : 0, u.id); if (dis) db.prepare('DELETE FROM admin_sessions WHERE admin_id=?').run(u.id); }
    if (role) db.prepare('DELETE FROM admin_sessions WHERE admin_id=?').run(u.id);
    audit(req.admin.email, 'user.update', `${u.email}: ${role ? 'role→' + role : ''}${dis !== undefined ? ' disabled=' + (dis ? 1 : 0) : ''}`); res.json({ ok: true });
  });
  // public registration by invitation (the link carries the token in the #fragment, so it never reaches server logs or referrers)
  app.post('/api/admin/join/info', json, csrf, limit('adminjoin', 30, 15 * 60e3), (req, res) => {
    const t = String((req.body && req.body.token) || ''), i = /^[a-f0-9]{64}$/.test(t) && db.prepare('SELECT * FROM admin_invites WHERE token_hash=? AND used=0 AND expires>?').get(sha(t), now());
    if (!i) return res.status(404).json({ error: 'Odkaz je neplatný, použitý nebo vypršel. Požádejte administrátora o nový.' });
    res.json({ email: i.email, role: i.role, roleLabel: ROLES[i.role].label });
  });
  app.post('/api/admin/join', json, csrf, limit('adminjoin', 15, 15 * 60e3), (req, res) => {
    const t = String((req.body && req.body.token) || ''), pw = String((req.body && req.body.password) || '');
    const i = /^[a-f0-9]{64}$/.test(t) && db.prepare('SELECT * FROM admin_invites WHERE token_hash=? AND used=0 AND expires>?').get(sha(t), now());
    if (!i) return res.status(404).json({ error: 'Odkaz je neplatný, použitý nebo vypršel.' });
    if (pw.length < 12 || /^(.)\1+$/.test(pw) || pw.toLowerCase().includes(i.email.split('@')[0].toLowerCase())) return res.status(400).json({ error: 'Heslo musí mít alespoň 12 znaků, nesmí se opakovat ani obsahovat část e-mailu.' });
    if (db.prepare('SELECT 1 FROM admins WHERE email=?').get(i.email)) return res.status(409).json({ error: 'Účet už existuje.' });
    db.prepare('INSERT INTO admins(email,pass_hash,must_change,created_at,role,last_login) VALUES(?,?,0,?,?,?)').run(i.email, hashPw(pw), now(), i.role, now());
    const id = db.prepare('SELECT id FROM admins WHERE email=?').get(i.email).id;
    db.prepare('UPDATE admin_invites SET used=1 WHERE token_hash=?').run(i.token_hash); audit(i.email, 'invite.accept', i.role);
    const tok = crypto.randomBytes(32).toString('hex'); db.prepare('INSERT INTO admin_sessions(token_hash,admin_id,expires,created) VALUES(?,?,?,?)').run(sha(tok), id, now() + SESSION_H * 3600e3, now());
    cookie(res, tok, SESSION_H * 3600); res.json({ ok: true, role: i.role });
  });
  app.get('/api/admin/requests', mw, (req, res) => {
    const rows = req.role === 'admin' ? db.prepare('SELECT id,at,email,method,path,summary,status,decided_by,decided_at,note,result FROM change_requests ORDER BY id DESC LIMIT 100').all()
      : db.prepare('SELECT id,at,email,method,path,summary,status,decided_by,decided_at,note,result FROM change_requests WHERE admin_id=? ORDER BY id DESC LIMIT 50').all(req.admin.id);
    res.json({ requests: rows, pending: db.prepare("SELECT COUNT(*) n FROM change_requests WHERE status='pending'").get().n });
  });
  app.post('/api/admin/requests/:id/reject', json, mw, onlyAdmin, (req, res) => {
    const r = db.prepare("UPDATE change_requests SET status='rejected',decided_by=?,decided_at=?,note=? WHERE id=? AND status='pending'").run(req.admin.email, now(), String((req.body && req.body.note) || '').slice(0, 300), Number(req.params.id));
    if (!r.changes) return res.status(404).json({ error: 'Žádost nenalezena nebo už byla vyřízena.' });
    const q = db.prepare('SELECT * FROM change_requests WHERE id=?').get(Number(req.params.id)); audit(req.admin.email, 'request.reject', '#' + q.id);
    sendMail(q.email, 'Změna nastavení zamítnuta', `Vaše žádost č. ${q.id} byla zamítnuta administrátorem ${req.admin.email}.${q.note ? '\nDůvod: ' + q.note : ''}`); res.json({ ok: true });
  });
  app.post('/api/admin/requests/:id/approve', json, mw, onlyAdmin, async (req, res) => {
    const q = db.prepare("SELECT * FROM change_requests WHERE id=? AND status='pending'").get(Number(req.params.id)); if (!q) return res.status(404).json({ error: 'Žádost nenalezena nebo už byla vyřízena.' });
    if (q.admin_id === req.admin.id) return res.status(400).json({ error: 'Vlastní změnu nelze schválit.' });
    db.prepare("UPDATE change_requests SET status='applying' WHERE id=?").run(q.id);
    let ok = false, msg = '';
    try {
      const body = JSON.parse(decrypt(q.payload).slice(1));   // replay with the approving administrator's own session
      const r = await fetch(`http://127.0.0.1:${Number(env.PORT) || 3000}${q.path}`, { method: q.method, headers: { cookie: req.headers.cookie, 'x-requested-with': 'fetch', 'content-type': 'application/json' }, body: JSON.stringify(body) });
      ok = r.ok; msg = ok ? 'použito' : ((await r.json().catch(() => ({}))).error || 'HTTP ' + r.status);
    } catch (e) { msg = e.message; }
    db.prepare('UPDATE change_requests SET status=?,decided_by=?,decided_at=?,result=? WHERE id=?').run(ok ? 'applied' : 'failed', req.admin.email, now(), msg, q.id);
    audit(req.admin.email, ok ? 'request.apply' : 'request.fail', `#${q.id} ${msg}`);
    sendMail(q.email, ok ? 'Změna nastavení schválena' : 'Změnu nastavení se nepodařilo použít', ok ? `Vaše žádost č. ${q.id} byla schválena (${req.admin.email}) a použita.` : `Žádost č. ${q.id} byla schválena, ale nešla použít: ${msg}`);
    res.status(ok ? 200 : 400).json(ok ? { ok: true } : { error: 'Změnu se nepodařilo použít: ' + msg });
  });
  // administrator invitation from the CLI (first access link): create(email,reset) is for the password flow, invite for the link flow
  const invite = (email, role) => { email = validEmail(email); if (!email || !ROLES[role || 'admin']) throw new Error('Neplatný e-mail nebo role.'); return { email, url: mkInvite(email, role || 'admin', 'cli'), text: inviteMail(email, role || 'admin', null) }; };
  return { mw, create, invite, ROLES, hasAdmin: () => !!db.prepare('SELECT 1 FROM admins').get(), mailText };
};
