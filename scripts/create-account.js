// Creates a ready-to-use licence account (username + password) directly in the database.
// Usage: node --env-file=.env scripts/create-account.js <username> <email> [password]   (password is generated if omitted)
const Database=require('better-sqlite3'),crypto=require('crypto'),path=require('path'),fs=require('fs');
const [u,email,pw0]=process.argv.slice(2);if(!u||!email){console.error('usage: create-account.js <username> <email> [password]');process.exit(1)}
if(!/^[a-z0-9._-]{3,32}$/.test(u)){console.error('bad username');process.exit(1)}
const pw=pw0||crypto.randomBytes(12).toString('base64url');if(pw.length<10){console.error('password min 10 chars');process.exit(1)}
const file=process.env.DB_FILE||path.join(__dirname,'..','data','app.db');fs.mkdirSync(path.dirname(file),{recursive:true});
const db=new Database(file);db.pragma('journal_mode = WAL');
if(!db.prepare("SELECT name FROM sqlite_master WHERE name='licenses'").get()){console.error('Start the server once first (it creates the tables).');process.exit(1)}
const salt=crypto.randomBytes(16),hash=salt.toString('hex')+':'+crypto.scryptSync(pw,salt,64).toString('hex'),t=Date.now(),oid='manual-'+crypto.randomBytes(5).toString('hex');
if(db.prepare('SELECT id FROM licenses WHERE username=?').get(u)){console.error('username exists');process.exit(1)}
db.transaction(()=>{db.prepare("INSERT INTO orders(id,email,method,status,amount,currency,created_at,paid_at) VALUES(?,?,?,?,?,?,?,?)").run(oid,email.toLowerCase(),'manual','paid',0,'czk',t,t);
db.prepare('INSERT INTO licenses(order_id,email,username,pass_hash,created_at) VALUES(?,?,?,?,?)').run(oid,email.toLowerCase(),u,hash,t)})();
console.log(JSON.stringify({username:u,email,password:pw}));
