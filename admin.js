'use strict';
// Admin backend: editable parameters (with help texts), overview, customers, test centre. All routes need an admin session (adminauth.js).
const P = (group, key, label, type, def, what, effect, extra) => Object.assign({ group, key, label, type, def, what, effect }, extra || {});
const PARAMS = [
  P('Platba převodem', 'BANK_IBAN', 'IBAN účtu pro převody', 'text', '', 'Číslo účtu, na které klienti posílají měsíční poplatek převodem. Zobrazí se v e-mailu a je v QR kódu.', 'Změna se projeví hned u nových objednávek a nových QR kódů. Již odeslané e-maily zůstávají s původním účtem, proto starý účet nechte po přechodnou dobu aktivní.', { validate: v => /^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(v.replace(/\s/g, '').toUpperCase()), norm: v => v.replace(/\s/g, '').toUpperCase(), error: 'IBAN má tvar například CZ5555000000003388294001.' }),
  P('Platba převodem', 'BANK_BIC', 'BIC / SWIFT', 'text', '', 'Kód banky pro zahraniční platby (u Raiffeisenbank RZBCCZPP).', 'Zobrazí se v platebních údajích a ve SEPA QR kódu. Nemění nic u již vystavených objednávek.'),
  P('Platba převodem', 'BANK_HOLDER', 'Příjemce platby', 'text', 'REVPAR s.r.o.', 'Název majitele účtu, který se zobrazí klientovi a v QR kódu.', 'Jen text pro klienta. Musí odpovídat názvu účtu, jinak může banka u QR platby hlásit rozdíl.'),
  P('Platba převodem', 'BANK_PERIOD_DAYS', 'Délka jednoho zaplaceného období (dny)', 'number', '30', 'O kolik dní se prodlouží licence po každé zaplacené platbě převodem.', 'Zkrácení nebo prodloužení se použije od příští zaplacené platby. Již zaplacená období se nemění.', { min: 7, max: 100 }),
  P('Platba převodem', 'BANK_REMIND_DAYS', 'Kolik dní před koncem poslat nový QR kód', 'number', '7', 'Kdy před koncem období klient dostane e-mail s novou výzvou k platbě a QR kódem.', 'Menší číslo = klient dostane výzvu později. Platí od nejbližší kontroly (každou hodinu).', { min: 1, max: 30 }),
  P('Platba převodem', 'BANK_GRACE_DAYS', 'Kolik dní po konci období čekat na platbu', 'number', '5', 'Po uplynutí období a této lhůty se přístup klienta pozastaví (data zůstanou).', 'Zvýšení dá klientům víc času, ale znamená víc dní používání bez zaplacení. Změna se uplatní i na již běžící licence.', { min: 0, max: 60 }),
  P('Licence a zařízení', 'DEVICE_BIND', 'Vázat licenci na jedno zařízení', 'bool', '1', 'Licence se při prvním přihlášení naváže na zařízení (prohlížeč) a na dalším počítači nefunguje.', 'Vypnutí povolí přihlášení odkudkoli. Zapnutí znovu naváže licenci při příštím přihlášení klienta na to zařízení, ze kterého se přihlásí první. Již navázané licence zůstávají navázané.'),
  P('Licence a zařízení', 'MAX_DEVICES', 'Počet současných přihlášení', 'number', '2', 'Kolik přihlášených relací jedné licence může být současně (0 = bez omezení).', 'Při překročení se klient musí odhlásit nejstarší. Při zapnuté vazbě na zařízení se týká jen relací na tomto zařízení.', { min: 0, max: 20 }),
  P('Licence a zařízení', 'IDLE_DAYS', 'Po kolika dnech nečinnosti se relace ruší', 'number', '14', 'Relace, která se tolik dní nepoužila, přestane platit a klient se musí přihlásit znovu.', 'Menší číslo = častější přihlašování, vyšší bezpečnost. Změna platí okamžitě.', { min: 1, max: 90 }),
  P('Licence a zařízení', 'REQUIRE_2FA', 'Povinné dvoufázové ověření', 'bool', '0', 'Klient musí mít zapnutý ověřovací kód (aplikace v telefonu), aby mohl otevřít aplikaci.', 'Po zapnutí musí každý klient bez 2FA nejdříve 2FA nastavit v sekci Účet, jinak aplikaci neotevře.'),
  P('Faktury a DPH', 'SELLER_COUNTRY', 'Země prodávajícího (kód)', 'text', 'CZ', 'Podle ní se rozhoduje, kdy se účtuje domácí DPH a kdy přenesená povinnost nebo OSS.', 'Neměňte, pokud nesídlíte jinde než v ČR. Mění režim DPH u nových plateb.', { validate: v => /^[A-Za-z]{2}$/.test(v), norm: v => v.toUpperCase(), error: 'Zadejte dvoupísmenný kód země.' }),
  P('Faktury a DPH', 'INVOICE_ITEM', 'Název položky na faktuře', 'text', 'Předplatné Hotel AI Visibility Platform (měsíc)', 'Text řádku faktury v iDokladu.', 'Použije se u nově vystavovaných faktur. Již vystavené se nemění.'),
  P('Faktury a DPH', 'INVOICE_TEXT', 'Úvodní text popisu faktury', 'text', 'Předplatné Hotel AI Visibility Platform', 'Začátek popisu faktury, za ním se doplní období.', 'Použije se u nově vystavovaných faktur.'),
  P('Faktury a DPH', 'IDOKLAD_EMAIL_PDF', 'Posílat klientovi fakturu e-mailem (PDF)', 'bool', '0', 'Po vystavení faktury v iDokladu ji server pošle klientovi jako PDF.', 'Vypnutí = klient dostane fakturu jen pokud ji rozešle sám iDoklad. Zapnutí vyžaduje funkční SMTP.'),
  P('Faktury a DPH', 'VAT_RATES_JSON', 'Sazby DPH podle zemí (JSON)', 'textarea', '', 'Přepis sazeb DPH, například {"DE":19,"SK":23}. Prázdné = vestavěné sazby EU.', 'Mění výpočet DPH u nových plateb. Sazby jednou ročně zkontrolujte s účetní. Špatný JSON se neuloží.', { validate: v => { try { const o = JSON.parse(v); return o && typeof o === 'object' && Object.values(o).every(x => typeof x === 'number'); } catch { return false; } }, error: 'Neplatný JSON. Příklad: {"DE":19}' }),
  P('E-maily a kontakty', 'SUPPORT_EMAIL', 'E-mail podpory', 'email', 'support@hotelai.cz', 'Kontakt, který se zobrazí klientům v hláškách a e-mailech.', 'Jen text. Schránka musí existovat.'),
  P('E-maily a kontakty', 'SALES_EMAIL', 'E-mail obchodu', 'email', 'sales@hotelai.cz', 'Obchodní dotazy, objednávky a platby převodem; zde chodí také měsíční report plateb.', 'Jen informativní. Schránka musí existovat a být pravidelně čtena.'),
  P('E-maily a kontakty', 'INFO_EMAIL', 'Obecný kontakt', 'email', 'info@hotelai.cz', 'Obecný veřejný kontakt na webu.', 'Jen informativní. Schránka musí existovat.'),
  P('E-maily a kontakty', 'OWNER_EMAIL', 'E-mail pro upozornění provozovatele', 'email', 'patricny@hotelai.cz', 'Sem chodí varování: neúspěšná fakturace, nedoplatky, OSS platby, vrácené platby.', 'Pokud je prázdný, upozornění se jen zapíší do logu serveru a můžete je přehlédnout. Doporučuji vyplnit.'),
  P('E-maily a kontakty', 'REPORT_EMAIL', 'E-mail pro měsíční report plateb', 'email', 'sales@hotelai.cz', 'Kam se každý měsíc posílají CSV platby a výplaty pro účetnictví.', 'Změna se projeví u dalšího reportu (1. v měsíci). Již odeslané se neposílají znovu.'),
  P('E-maily a kontakty', 'MAIL_FROM', 'Odesílatel e-mailů', 'text', '', 'Jméno a adresa, ze které odcházejí e-maily klientům, například REVPAR s.r.o. <noreply@hotelai.cz>.', 'Adresa musí být ověřená u SMTP poskytovatele (SPF, DKIM), jinak e-maily mohou končit ve spamu.'),
  P('E-maily a kontakty', 'APP_NAME', 'Název aplikace', 'text', 'Hotel AI Visibility', 'Zobrazuje se v ověřovací aplikaci při nastavení dvoufázového ověření.', 'Platí pro nově nastavená 2FA. Již nastavená se nemění.'),
  P('E-maily a kontakty', 'PRODUCT_NAME', 'Název produktu ve Stripe', 'text', 'Hotel AI Visibility Platform – měsíční předplatné', 'Název předplatného na platební stránce Stripe a ve výpisu klienta.', 'Použije se u nových objednávek.'),
  P('Platební brána', 'STRIPE_PAYMENT_METHODS', 'Omezit platební metody ve Stripe', 'text', '', 'Čárkami oddělený seznam, například card,paypal. Prázdné = metody podle nastavení ve Stripe (doporučeno).', 'Pokud vyplníte, klient uvidí jen tyto metody. Pozor: překlep nebo nepodporovaná metoda způsobí, že se platební stránka neotevře.'),
  P('Platební brána', 'STRIPE_TOS', 'Vyžadovat zaškrtnutí podmínek ve Stripe', 'bool', '0', 'Přidá na platební stránku Stripe povinný souhlas s obchodními podmínkami.', 'V nastavení Stripe musí být vyplněna adresa podmínek, jinak se platební stránka neotevře.'),
  P('Testování', 'TEST_EMAILS', 'Testovací e-maily', 'text', 'patricny@gmail.com', 'E-maily, u kterých testovací centrum smí simulovat platbu, posunout konec období nebo smazat data.', 'Čárkami oddělený seznam. Testovací funkce fungují jen pro tyto adresy, nikdy ne pro skutečné klienty.'),
  P('Dodavatelé', 'PROVIDER_MAIL', 'Dodavatel e-mailu', 'select', '', 'Který SMTP dodavatel odesílá e-maily.', 'Přepnutí platí hned.', { options: ['forpsi', 'brevo', 'mailgun', 'sendgrid', 'ses', 'custom'] }),
  P('Dodavatelé', 'PROVIDER_CARD', 'Dodavatel plateb kartou', 'select', '', 'Který dodavatel přijímá platby kartou.', 'Přepnutí platí hned. Již běžící předplatná zůstávají u původního dodavatele.', { options: ['stripe', 'none'] }),
  P('Dodavatelé', 'PROVIDER_INVOICING', 'Dodavatel fakturace', 'select', '', 'Který systém vystavuje faktury.', 'Přepnutí platí hned. Čekající faktury se vystaví u nově zvoleného dodavatele.', { options: ['idoklad', 'none'] }),
  P('Dodavatelé', 'PROVIDER_BANK', 'Párování plateb převodem', 'select', '', 'Jak se zjišťuje, že klient zaplatil převodem.', 'Přepnutí platí hned.', { options: ['fio', 'manual'] }),
  P('Dodavatelé', 'SMTP_HOST', 'SMTP server (jen u volby Jiný SMTP)', 'text', '', 'Adresa SMTP serveru.', 'Použije se jen u dodavatele „Jiný SMTP server“.'),
  P('Dodavatelé', 'SMTP_PORT', 'SMTP port', 'number', '587', 'Port SMTP serveru (587 STARTTLS, 465 SSL).', 'Použije se jen u „Jiný SMTP server“.', { min: 1, max: 65535 }),
  P('Dodavatelé', 'SMTP_SECURE', 'SMTP přes SSL (port 465)', 'bool', '0', 'Zapnout u portu 465.', 'Použije se jen u „Jiný SMTP server“.'),
  P('Dodavatelé', 'SMTP_USER', 'SMTP uživatel', 'text', '', 'Přihlašovací jméno k SMTP (u Forpsi celá adresa schránky).', 'Změna platí u dalšího e-mailu.'),
  P('Dodavatelé', 'SMTP_PASS', 'SMTP heslo / klíč', 'secret', '', 'Heslo schránky nebo SMTP klíč dodavatele.', 'Ukládá se šifrovaně a znovu se nezobrazuje.'),
  P('Dodavatelé', 'STRIPE_SECRET_KEY', 'Stripe tajný klíč', 'secret', '', 'Tajný klíč sk_… nebo rk_… ze Stripe.', 'Ukládá se šifrovaně. Test (sk_test) a ostrý režim se pozná podle klíče.'),
  P('Dodavatelé', 'STRIPE_WEBHOOK_SECRET', 'Stripe webhook secret', 'secret', '', 'Podpisový klíč whsec_… webhooku.', 'Bez něj server nepřijme potvrzení plateb ze Stripe.'),
  P('Dodavatelé', 'IDOKLAD_CLIENT_ID', 'iDoklad Client ID', 'text', '', 'Identifikátor aplikace z iDokladu.', 'Bez něj se faktury nevystavují.'),
  P('Dodavatelé', 'IDOKLAD_CLIENT_SECRET', 'iDoklad Client Secret', 'secret', '', 'Tajný klíč aplikace z iDokladu.', 'Ukládá se šifrovaně.'),
  P('Dodavatelé', 'FIO_TOKEN', 'Fio token (jen čtení)', 'secret', '', 'Token jen pro čtení z internetbankingu Fio.', 'Ukládá se šifrovaně; kontrola plateb každých 10 minut.'),
];
const BYKEY = Object.fromEntries(PARAMS.map(p => [p.key, p]));

module.exports = function init({ encrypt, readState, app, db, env, overrides, admin, json, now, sendMail, billing, bank, deliver, priceOf, fmt, CURRENCIES, stripe, BASE, extra }) {
  db.exec(`CREATE TABLE IF NOT EXISTS settings(k TEXT PRIMARY KEY, v TEXT)`);
  const eff = k => env[k] != null && env[k] !== '' ? env[k] : BYKEY[k].def;
  const src = k => overrides.has(k) ? 'admin' : (process.env[k] != null && process.env[k] !== '' ? '.env' : 'výchozí');
  const testEmails = () => String(eff('TEST_EMAILS')).split(',').map(x => x.trim().toLowerCase()).filter(Boolean);
  const isTest = e => testEmails().includes(String(e || '').toLowerCase());

  app.get('/api/admin/params', admin, (req, res) => res.json(PARAMS.map(p => ({ group: p.group, key: p.key, label: p.label, type: p.type, what: p.what, effect: p.effect, min: p.min, max: p.max, def: p.def, options: p.options, value: p.type === 'secret' ? (eff(p.key) ? '••••••' : '') : eff(p.key), source: src(p.key) }))));
  app.put('/api/admin/params', admin, json, (req, res) => {
    const b = req.body || {}, changed = {};
    for (const [k, raw] of Object.entries(b)) {
      const p = BYKEY[k]; if (!p) return res.status(400).json({ error: 'Neznámý parametr ' + k });
      let v = raw == null ? '' : String(raw).trim();
      if (v === '') { db.prepare('DELETE FROM settings WHERE k=?').run('p:' + k); overrides.delete(k); changed[k] = null; continue; }
      if (p.type === 'secret' && v === '••••••') continue;
      if (p.type === 'select' && !(p.options || []).includes(v)) return res.status(400).json({ error: `${p.label}: neznámá volba.` });
      if (p.type === 'bool') v = (v === '1' || v === 'true' || v === 'on') ? '1' : '0';
      if (p.type === 'number') { const n = Number(v); if (!Number.isFinite(n) || n < (p.min ?? -1e9) || n > (p.max ?? 1e9)) return res.status(400).json({ error: `${p.label}: číslo mezi ${p.min ?? '-'} a ${p.max ?? '-'}.` }); v = String(Math.round(n)); }
      if (p.type === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v)) return res.status(400).json({ error: `${p.label}: neplatný e-mail.` });
      if (p.validate && !p.validate(v)) return res.status(400).json({ error: p.error || `${p.label}: neplatná hodnota.` });
      if (p.norm) v = p.norm(v);
      db.prepare("INSERT INTO settings(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v").run('p:' + k, p.type === 'secret' ? 'enc:' + encrypt(v) : v); overrides.set(k, v); changed[k] = p.type === 'secret' ? '••••••' : v;
    }
    res.json({ ok: true, changed });
  });

  app.get('/api/admin/overview', admin, (req, res) => {
    const n = q => db.prepare(q).get().n, mrr = {};
    for (const r of db.prepare("SELECT price_currency c, SUM(price_amount) s, COUNT(*) n FROM licenses WHERE status='active' AND price_amount IS NOT NULL GROUP BY price_currency").all()) mrr[r.c] = { licences: r.n, monthly: r.s / 100 };
    res.json({
      licences: { active: n("SELECT COUNT(*) n FROM licenses WHERE status='active'"), suspended: n("SELECT COUNT(*) n FROM licenses WHERE status='suspended'"), revoked: n("SELECT COUNT(*) n FROM licenses WHERE status='revoked'") },
      monthly_recurring: mrr,
      pending_bank_orders: n("SELECT COUNT(*) n FROM orders WHERE method='bank' AND status='pending'"),
      invoice_queue: { waiting: n("SELECT COUNT(*) n FROM payments WHERE inv_status='pending' AND kind='payment'"), errors: n("SELECT COUNT(*) n FROM payments WHERE inv_status='error'"), manual: n("SELECT COUNT(*) n FROM payments WHERE inv_status='manual'") },
      payments_30d: db.prepare("SELECT currency, COUNT(*) n, ROUND(SUM(gross),2) gross FROM payments WHERE paid_at>? AND kind='payment' GROUP BY currency").all(now() - 30 * 864e5),
      integrations: { stripe: stripe.on(), stripe_mode: !env.STRIPE_SECRET_KEY ? null : /^(sk|rk)_test/.test(env.STRIPE_SECRET_KEY) ? 'test' : 'ostrý', stripe_webhook: !!env.STRIPE_WEBHOOK_SECRET, idoklad: !!env.IDOKLAD_CLIENT_ID && !!env.IDOKLAD_CLIENT_SECRET, smtp: !!env.SMTP_HOST, bank_account: !!eff('BANK_IBAN'), fio: !!env.FIO_TOKEN, base_url: BASE, owner_email: !!eff('OWNER_EMAIL'), report_email: !!eff('REPORT_EMAIL') },
      last_reports: db.prepare('SELECT month, sent_at FROM reports ORDER BY month DESC LIMIT 6').all(),
    });
  });
  app.get('/api/admin/licenses', admin, (req, res) => res.json(db.prepare("SELECT id,order_id,email,username,status,sub_status,bank,bank_until,stripe_customer IS NOT NULL AS card,price_amount,price_currency,device_label,created_at,last_login,totp_enabled FROM licenses ORDER BY created_at DESC LIMIT 500").all()));
  // ---------- GDPR: access (export) and erasure ----------
  db.exec(`CREATE TABLE IF NOT EXISTS gdpr_log(id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER, license_id INTEGER, kind TEXT, note TEXT)`);
  const isErased = l => /@erased\.invalid$/.test(l.email);
  const lic = id => db.prepare('SELECT * FROM licenses WHERE id=?').get(id);
  app.post('/api/admin/licenses/:id/gdpr-export', admin, json, (req, res) => {
    const l = lic(req.params.id); if (!l) return res.status(404).json({ error: 'Licence neexistuje.' });
    const { pass_hash, code_hash, totp_secret, recovery, device_hash, ...lrow } = l;
    const orders = db.prepare('SELECT * FROM orders WHERE id=? OR email=?').all(l.order_id, l.email);
    const st = db.prepare('SELECT data FROM app_state WHERE license_id=?').get(l.id);
    let appData = null; try { appData = st ? JSON.parse(readState(st.data)) : null; } catch { appData = null; }
    db.prepare('INSERT INTO gdpr_log(at,license_id,kind,note) VALUES(?,?,?,?)').run(now(), l.id, 'export', '');
    res.set('Cache-Control', 'no-store');
    res.json({ exported_at: new Date().toISOString(), controller: 'REVPAR s.r.o., IČO 28424506', license: lrow, orders,
      payments: db.prepare('SELECT * FROM payments WHERE license_id=?').all(l.id),
      sessions: db.prepare('SELECT created,last_seen,ua,ip FROM sessions WHERE license_id=?').all(l.id), app_data: appData,
      note: 'Hesla, kódy a tajemství 2FA jsou uložena jen jako nevratné otisky nebo šifrovaně a do exportu nepatří.' });
  });
  app.post('/api/admin/licenses/:id/gdpr-erase', admin, json, async (req, res) => {
    const l = lic(req.params.id); if (!l) return res.status(404).json({ error: 'Licence neexistuje.' });
    if (isErased(l)) return res.status(409).json({ error: 'Údaje této licence už byly vymazány.' });
    const b = req.body || {};
    if (String(b.confirm || '').trim().toLowerCase() !== String(l.email).toLowerCase()) return res.status(400).json({ error: 'Potvrzení nesedí: napište přesně e-mail klienta.' });
    const anonInv = b.anonymizeInvoices === true, ph = 'erased-' + l.id + '@erased.invalid', done = [], kept = [], manual = [];
    let stripeNote = null;
    if (stripe.on() && l.stripe_customer) { try { await stripe.customers.del(l.stripe_customer); stripeNote = 'ok'; } catch (e) { stripeNote = 'chyba: ' + e.message; } }
    const other = db.prepare('SELECT COUNT(*) n FROM licenses WHERE email=? AND id<>?').get(l.email, l.id).n;
    db.transaction(() => {
      db.prepare('DELETE FROM sessions WHERE license_id=?').run(l.id); done.push('přihlášená zařízení a relace');
      db.prepare('DELETE FROM app_state WHERE license_id=?').run(l.id); done.push('všechna data aplikace (hotely, skeny, historie, vlastní prompty)');
      const oids = db.prepare('SELECT id FROM orders WHERE id=?' + (other ? '' : ' OR email=?')).all(...(other ? [l.order_id] : [l.order_id, l.email])).map(x => x.id);
      for (const o of oids) { db.prepare('UPDATE orders SET email=? WHERE id=?').run(ph, o); try { db.prepare('UPDATE bank_tx SET sender=NULL, message=NULL WHERE order_id=?').run(o); } catch {} }
      done.push('e-mail u objednávek a údaje odesílatele u bankovních plateb');
      db.prepare("UPDATE licenses SET email=?, username=NULL, pass_hash=NULL, code_hash=NULL, totp_secret=NULL, totp_enabled=0, recovery=NULL, device_hash=NULL, device_label=NULL, stripe_customer=NULL, stripe_sub=NULL, status='revoked' WHERE id=?").run(ph, l.id);
      done.push('e-mail, uživatelské jméno, heslo, přístupový kód, 2FA a vazba na zařízení; licence zrušena');
      if (anonInv) { db.prepare("UPDATE payments SET email=?, name=NULL, address=NULL, vat_id=NULL WHERE license_id=?").run(ph, l.id); done.push('jméno, adresa a DIČ na lokálních záznamech plateb'); }
      else { db.prepare('UPDATE payments SET email=? WHERE license_id=?').run(ph, l.id); kept.push('Fakturační údaje (jméno, adresa, DIČ, částky) u plateb a faktur: zákonná povinnost uchovávat účetní doklady (zákon č. 563/1991 Sb., čl. 17 odst. 3 písm. b GDPR).'); }
      db.prepare('INSERT INTO gdpr_log(at,license_id,kind,note) VALUES(?,?,?,?)').run(now(), l.id, 'erase', (anonInv ? 'vč. faktur' : 'faktury ponechány') + '; stripe: ' + (stripeNote || 'n/a'));
    })();
    if (stripeNote) done.push('zákazník ve Stripe: ' + stripeNote); else if (l.stripe_customer) manual.push('Stripe: zákazníka smažte ručně v dashboardu.');
    if (l.ido_partner) manual.push('iDoklad: kontakt klienta upravte nebo anonymizujte ručně; vystavené faktury se musí uchovat.');
    manual.push('Zálohy databáze (denní zálohy na serveru) obsahují údaje do doby, než se přepíší; počítejte s tím v lhůtě pro vyřízení žádosti.', 'Pokud klient psal na e-mail, korespondenci ve schránkách support@ / sales@ posuďte a případně smažte ručně.');
    res.json({ ok: true, erased: done, retained: kept, manual });
  });
  app.post('/api/admin/licenses/:id/activate', admin, (req, res) => { db.prepare("UPDATE licenses SET status='active' WHERE id=? AND status IN ('suspended','revoked')").run(req.params.id); res.json({ ok: true }); });

  // ---------- testing centre (only for TEST_EMAILS) ----------
  app.get('/api/admin/test/info', admin, (req, res) => {
    const e = testEmails()[0] || 'patricny@gmail.com', q = encodeURIComponent(e);
    res.json({
      emails: testEmails(), stripe_mode: !env.STRIPE_SECRET_KEY ? null : /^(sk|rk)_test/.test(env.STRIPE_SECRET_KEY) ? 'test' : 'ostrý',
      links: [
        { step: 1, label: 'Objednávka (EUR), e-mail předvyplněn', url: `${BASE}/?email=${q}&cur=eur` },
        { step: 1, label: 'Objednávka (CZK)', url: `${BASE}/?email=${q}&cur=czk` },
        { step: 1, label: 'Objednávka (USD)', url: `${BASE}/?email=${q}&cur=usd` },
        { step: 2, label: 'Přihlášení kódem nebo jménem', url: `${BASE}/login` },
        { step: 3, label: 'Účet: jméno, heslo, 2FA, zařízení, předplatné', url: `${BASE}/account` },
        { step: 4, label: 'Aplikace', url: `${BASE}/app` },
        { step: 5, label: 'Obchodní podmínky', url: `${BASE}/terms.html` },
        { step: 6, label: 'Správa (tato stránka)', url: `${BASE}/admin` },
      ],
      stripe_test_cards: [['4242 4242 4242 4242', 'úspěšná platba'], ['4000 0027 6000 3184', 'vyžaduje 3D Secure'], ['4000 0000 0000 0002', 'zamítnutá karta'], ['4000 0000 0000 0341', 'projde, další strhnutí selže'], ['DE89 3704 0044 0532 0130 00', 'testovací IBAN pro SEPA inkaso']],
    });
  });
  const testOrder = (req, res) => { const o = db.prepare('SELECT * FROM orders WHERE id=?').get(req.body && req.body.order_id); if (!o) { res.status(404).json({ error: 'Objednávka neexistuje.' }); return null; } if (!isTest(o.email)) { res.status(403).json({ error: 'Simulace je jen pro testovací e-maily (' + testEmails().join(', ') + ').' }); return null; } return o; };
  app.post('/api/admin/test/simulate-paid', admin, json, async (req, res) => {
    const o = testOrder(req, res); if (!o) return;
    const r = o.method === 'bank' ? await bank.markPaid(o.id, null) : await deliver(o.id);
    if (r.error) return res.status(400).json(r); res.json({ ok: true, ...r });
  });
  app.post('/api/admin/test/bank-until', admin, json, (req, res) => {
    const l = db.prepare('SELECT * FROM licenses WHERE id=?').get(req.body && req.body.license_id); if (!l) return res.status(404).json({ error: 'Licence neexistuje.' });
    if (!isTest(l.email)) return res.status(403).json({ error: 'Jen pro testovací e-maily.' });
    const days = Number(req.body.days); if (!Number.isFinite(days)) return res.status(400).json({ error: 'days' });
    db.prepare('UPDATE licenses SET bank=1, bank_until=?, bank_remind=0 WHERE id=?').run(now() + days * 864e5, l.id); res.json({ ok: true });
  });
  app.post('/api/admin/test/lifecycle', admin, async (req, res) => { await bank.lifecycle(); res.json({ ok: true }); });
  app.post('/api/admin/test/cleanup', admin, (req, res) => {
    const em = testEmails(), out = { licences: 0, orders: 0, payments: 0 };
    db.transaction(() => { for (const e of em) {
      for (const l of db.prepare('SELECT id FROM licenses WHERE lower(email)=?').all(e)) { db.prepare('DELETE FROM sessions WHERE license_id=?').run(l.id); db.prepare('DELETE FROM app_state WHERE license_id=?').run(l.id); db.prepare('DELETE FROM price_changes WHERE license_id=?').run(l.id); out.payments += db.prepare('DELETE FROM payments WHERE license_id=?').run(l.id).changes; out.licences += db.prepare('DELETE FROM licenses WHERE id=?').run(l.id).changes; }
      out.orders += db.prepare('DELETE FROM orders WHERE lower(email)=?').run(e).changes; db.prepare('DELETE FROM bank_tx WHERE order_id IS NOT NULL AND order_id NOT IN (SELECT id FROM orders)').run(); } })();
    res.json({ ok: true, ...out });
  });
  return { PARAMS };
};

module.exports.PARAMS = PARAMS;
