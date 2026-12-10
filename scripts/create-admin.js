// Creates (or with --reset re-issues) an administrator: generates an initial password, valid 72 h, must be changed at first sign-in.
// The password is printed here and e-mailed when SMTP is configured in .env.
// Usage: node --env-file=.env scripts/create-admin.js <email> [--reset] [--no-mail]
//        node --env-file=.env scripts/create-admin.js <email> --reset-2fa   (lost phone)
//        node --env-file=.env scripts/create-admin.js <email> --invite [--role=admin|editor|viewer]   (unique registration link)
const Database = require('better-sqlite3'), crypto = require('crypto'), path = require('path'), fs = require('fs');
const args = process.argv.slice(2), email = (args.find(a => !a.startsWith('--')) || '').trim().toLowerCase(), reset = args.includes('--reset'), noMail = args.includes('--no-mail');
if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) { console.error('usage: create-admin.js <email> [--reset] [--no-mail]'); process.exit(1); }
const file = process.env.DB_FILE || path.join(__dirname, '..', 'data', 'app.db'); fs.mkdirSync(path.dirname(file), { recursive: true });
const db = new Database(file); db.pragma('journal_mode = WAL');
db.exec(`CREATE TABLE IF NOT EXISTS admins(id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT UNIQUE NOT NULL, pass_hash TEXT NOT NULL, must_change INTEGER DEFAULT 1, initial_expires INTEGER, created_at INTEGER, last_login INTEGER);
  CREATE TABLE IF NOT EXISTS admin_sessions(token_hash TEXT PRIMARY KEY, admin_id INTEGER NOT NULL, expires INTEGER NOT NULL, created INTEGER NOT NULL);`);
if (args.includes('--reset-2fa')) {   // lost phone: switches 2FA off for this administrator (it must be set up again at the next sign-in)
  const r = db.prepare('UPDATE admins SET totp_enabled=0,totp_secret=NULL,totp_pending=NULL WHERE email=?').run(email);
  if (r.changes) db.prepare('DELETE FROM admin_sessions WHERE admin_id=(SELECT id FROM admins WHERE email=?)').run(email);
  console.log(r.changes ? '2FA reset for ' + email : 'No such administrator'); process.exit(r.changes ? 0 : 1);
}
if (args.includes('--invite')) {   // unique single-use registration link (valid 7 days); role: admin (default) | editor | viewer
  const role = ((args.find(a => a.startsWith('--role=')) || '--role=admin').split('=')[1]);
  if (!['admin', 'editor', 'viewer'].includes(role)) { console.error('role must be admin, editor or viewer'); process.exit(1); }
  db.exec("CREATE TABLE IF NOT EXISTS admin_invites(token_hash TEXT PRIMARY KEY, email TEXT NOT NULL, role TEXT NOT NULL, created_by TEXT, created INTEGER, expires INTEGER, used INTEGER DEFAULT 0)");
  const tok = crypto.randomBytes(32).toString('hex'), t0 = Date.now();
  db.prepare('DELETE FROM admin_invites WHERE email=? AND used=0').run(email);
  db.prepare('INSERT INTO admin_invites(token_hash,email,role,created_by,created,expires) VALUES(?,?,?,?,?,?)').run(crypto.createHash('sha256').update(tok).digest('hex'), email, role, 'cli', t0, t0 + 7 * 24 * 3600e3);
  const url = (process.env.BASE_URL || 'http://localhost:3000').replace(/\/$/, '') + '/admin/join#' + tok;
  console.log(`\nRegistration link for ${email} (role: ${role}, single use, valid 7 days):\n${url}\n\nOpen it, set a password (min. 12 characters). Do not share the link.`);
  process.exit(0);
}
const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789', pw = Array.from({ length: 16 }, () => ALPHA[crypto.randomInt(ALPHA.length)]).join('');
const salt = crypto.randomBytes(16), hash = salt.toString('hex') + ':' + crypto.scryptSync(pw, salt, 64).toString('hex'), t = Date.now(), ex = t + 72 * 3600e3;
const a = db.prepare('SELECT id FROM admins WHERE email=?').get(email);
if (a && !reset) { console.error('Administrator exists. Use --reset to issue a new initial password.'); process.exit(1); }
if (a) { db.prepare('UPDATE admins SET pass_hash=?, must_change=1, initial_expires=? WHERE id=?').run(hash, ex, a.id); db.prepare('DELETE FROM admin_sessions WHERE admin_id=?').run(a.id); }
else db.prepare('INSERT INTO admins(email,pass_hash,must_change,initial_expires,created_at) VALUES(?,?,1,?,?)').run(email, hash, ex, t);
const BASE = (process.env.BASE_URL || 'http://localhost:3000').replace(/\/$/, '');
const text = `Dobrý den,\n\nbyl vám vytvořen přístup do administrace Hotel AI Visibility.\n\nAdresa: ${BASE}/admin\nE-mail: ${email}\nÚvodní heslo: ${pw}\n\nHeslo platí 72 hodin. Při prvním přihlášení si nastavíte vlastní heslo a v záložce „Můj účet“ můžete změnit i e-mail.\nTuto zprávu po přihlášení smažte.\n\nREVPAR s.r.o.`;
console.log(`\nAdministrator: ${email}\nInitial password (valid 72 h, must be changed at first sign-in): ${pw}\nLogin: ${BASE}/admin\n`);
(async () => {
  const c = require('../providers').mailConfig(process.env);
  if (noMail || !c.host || !c.user || !c.pass) { console.log('E-mail not sent (SMTP not configured in .env or --no-mail). Give the password to the administrator over a secure channel.'); return; }
  try {
    await require('nodemailer').createTransport({ host: c.host, port: c.port, secure: c.secure, auth: { user: c.user, pass: c.pass } })
      .sendMail({ from: process.env.MAIL_FROM || c.user, to: email, subject: 'Přístup do administrace Hotel AI Visibility', text });
    console.log('Initial password e-mailed to ' + email);
  } catch (e) { console.log('E-mail failed: ' + e.message + '. Give the password over a secure channel.'); }
})();
