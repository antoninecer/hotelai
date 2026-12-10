// Creates (or resets) tester accounts tester1..tester5 directly in the database.
// Tester accounts: no payment, no scan limit, no device binding, no device limit, no 2FA requirement.
// Usage: node --env-file=.env scripts/create-testers.js [--reset] [password1 password2 ... password5]
//   Passwords (min. 10 characters) are generated if omitted. Existing accounts are only changed with --reset.
const Database = require('better-sqlite3'), crypto = require('crypto'), path = require('path'), fs = require('fs');
const args = process.argv.slice(2), reset = args.includes('--reset'), given = args.filter(a => a !== '--reset');
const file = process.env.DB_FILE || path.join(__dirname, '..', 'data', 'app.db'); fs.mkdirSync(path.dirname(file), { recursive: true });
const db = new Database(file); db.pragma('journal_mode = WAL');
if (!db.prepare("SELECT name FROM sqlite_master WHERE name='licenses'").get()) { console.error('Start the server once first (it creates the tables).'); process.exit(1); }
const cols = db.prepare('PRAGMA table_info(licenses)').all().map(c => c.name);
if (!cols.includes('kind')) { console.error('Start the new server version once first (it adds the kind column).'); process.exit(1); }
const hash = pw => { const salt = crypto.randomBytes(16); return salt.toString('hex') + ':' + crypto.scryptSync(pw, salt, 64).toString('hex'); };
const out = [];
for (let i = 1; i <= 5; i++) {
  const u = 'tester' + i, email = u + '@hotelai.cz', pw = given[i - 1] || crypto.randomBytes(12).toString('base64url');
  if (pw.length < 10) { console.error('password for ' + u + ' must have at least 10 characters'); process.exit(1); }
  const ex = db.prepare('SELECT id FROM licenses WHERE username=?').get(u);
  if (ex && !reset) { out.push({ username: u, status: 'exists (use --reset to set a new password)' }); continue; }
  db.transaction(() => {
    if (ex) { db.prepare("UPDATE licenses SET pass_hash=?, kind='tester', status='active', trial_left=NULL, totp_enabled=0, totp_secret=NULL, recovery=NULL, device_hash=NULL, device_label=NULL WHERE id=?").run(hash(pw), ex.id); db.prepare('DELETE FROM sessions WHERE license_id=?').run(ex.id); }
    else {
      const t = Date.now(), oid = 'tester-' + crypto.randomBytes(5).toString('hex');
      db.prepare("INSERT INTO orders(id,email,method,status,amount,currency,created_at,paid_at) VALUES(?,?,?,?,?,?,?,?)").run(oid, email, 'tester', 'paid', 0, 'czk', t, t);
      db.prepare("INSERT INTO licenses(order_id,email,username,pass_hash,created_at,kind,hotel_name) VALUES(?,?,?,?,?,?,?)").run(oid, email, u, hash(pw), t, 'tester', 'Tester ' + i);
    }
  })();
  out.push({ username: u, password: pw });
}
console.log(JSON.stringify(out, null, 2));
