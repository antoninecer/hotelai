'use strict';
// Registry of third-party providers. The application talks only to the "slot" (mail, card, invoicing, bank); which vendor
// fills a slot is chosen in /admin (drop-down). A vendor with adapter:true works now; adapter:false is listed as a known
// alternative that needs a small adapter file before it can be selected. Pricing/terms URLs are only used by the weekly watch
// and are editable in /admin. Notes are orientation only, always verify with the vendor.
const smtp = (label, host, port, hint, urls, note) => ({ label, adapter: true, preset: { host, port, secure: port === 465 }, hint, urls, note, fields: ['SMTP_USER', 'SMTP_PASS'] });
module.exports = {
  mail: {
    label: 'Odesílání e-mailů (SMTP)', default: 'forpsi',
    what: 'Odesílání kódů, faktur, QR plateb a upozornění. Všechny volby jsou běžné SMTP služby, takže přepnutí je okamžité.',
    options: {
      forpsi: smtp('Forpsi SMTP', 'smtp.forpsi.com', 587, 'Uživatel = celá adresa schránky, např. noreply@hotelai.cz. Heslo schránky.', ['https://www.forpsi.cz/e-mail'], 'Součást služby e-mail u Forpsi.'),
      brevo: smtp('Brevo (SMTP relay)', 'smtp-relay.brevo.com', 587, 'Uživatel a SMTP klíč z účtu Brevo (Nastavení → SMTP & API). Doména musí mít ověřený SPF a DKIM.', ['https://www.brevo.com/pricing/', 'https://www.brevo.com/legal/termsofuse/'], 'Měsíční limit zdarma, nad ním placené tarify.'),
      mailgun: smtp('Mailgun', 'smtp.mailgun.org', 587, 'SMTP přihlašovací údaje domény z účtu Mailgun.', ['https://www.mailgun.com/pricing/'], 'Platba podle objemu.'),
      sendgrid: smtp('SendGrid', 'smtp.sendgrid.net', 587, 'Uživatel je doslova „apikey“, heslo je API klíč.', ['https://sendgrid.com/en-us/pricing'], 'Platba podle objemu.'),
      ses: smtp('Amazon SES', 'email-smtp.eu-central-1.amazonaws.com', 587, 'SMTP přihlašovací údaje vytvořené v konzoli SES (ne přístupové klíče AWS). Region v hostiteli upravte přes volbu „Jiný SMTP“.', ['https://aws.amazon.com/ses/pricing/'], 'Platba za tisíc e-mailů.'),
      custom: { label: 'Jiný SMTP server', adapter: true, preset: {}, hint: 'Zadejte hostitele, port a přihlášení vlastního SMTP.', urls: [], fields: ['SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURE', 'SMTP_USER', 'SMTP_PASS'] }
    }
  },
  card: {
    label: 'Platba kartou', default: 'stripe',
    what: 'Přijímání plateb kartou a opakované předplatné.',
    options: {
      stripe: { label: 'Stripe', adapter: true, hint: 'Klíče najdete ve Stripe → Vývojáři → API klíče a Webhooky.', fields: ['STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET'], urls: ['https://stripe.com/en-cz/pricing', 'https://stripe.com/legal/ssa'], note: 'Poplatek za transakci.' },
      none: { label: 'Bez platby kartou (jen převod)', adapter: true, hint: 'Na webu zůstane jen platba převodem s QR kódem.', fields: [], urls: [] },
      comgate: { label: 'Comgate (adaptér k doplnění)', adapter: false, urls: ['https://www.comgate.cz/cs/cenik'], fields: [], note: 'Česká platební brána.' },
      gopay: { label: 'GoPay (adaptér k doplnění)', adapter: false, urls: ['https://www.gopay.com/cs/ceny'], fields: [], note: 'Česká platební brána.' },
      mollie: { label: 'Mollie (adaptér k doplnění)', adapter: false, urls: ['https://www.mollie.com/pricing'], fields: [], note: 'Evropská platební brána.' },
      paypal: { label: 'PayPal (adaptér k doplnění)', adapter: false, urls: ['https://www.paypal.com/cz/webapps/mpp/merchant-fees'], fields: [], note: 'Doplňková platební metoda.' }
    }
  },
  invoicing: {
    label: 'Fakturace', default: 'idoklad',
    what: 'Automatické vystavování faktur za přijaté platby.',
    options: {
      idoklad: { label: 'iDoklad', adapter: true, hint: 'Client ID a Client Secret z iDokladu (Nastavení → Propojení → Developer).', fields: ['IDOKLAD_CLIENT_ID', 'IDOKLAD_CLIENT_SECRET'], urls: ['https://www.idoklad.cz/cenik'], note: 'Měsíční předplatné fakturační služby.' },
      none: { label: 'Bez automatické fakturace (ruční, CSV)', adapter: true, hint: 'Faktury vystavujete ručně; měsíční CSV s platbami zůstává.', fields: [], urls: [] },
      fakturoid: { label: 'Fakturoid (adaptér k doplnění)', adapter: false, urls: ['https://www.fakturoid.cz/cenik/'], fields: [], note: 'Česká fakturační služba s API.' }
    }
  },
  bank: {
    label: 'Párování plateb převodem', default: 'fio',
    what: 'Automatické zjištění, že klient zaplatil převodem.',
    options: {
      fio: { label: 'Fio banka (API, jen čtení)', adapter: true, hint: 'Token jen pro čtení z internetbankingu Fio.', fields: ['FIO_TOKEN'], urls: [] },
      manual: { label: 'Ruční potvrzování plateb', adapter: true, hint: 'Platbu potvrdíte v administraci (záložka Banka); nic se nestahuje z banky.', fields: [], urls: [] }
    }
  },
  defaultOf(cat) { return this[cat].default; },
  // SMTP settings for a given environment-like object (also used by the CLI scripts)
  mailConfig(env) {
    const p = env.PROVIDER_MAIL || this.mail.default, o = this.mail.options[p] || this.mail.options[this.mail.default];
    if (p === 'custom') return { host: env.SMTP_HOST, port: Number(env.SMTP_PORT) || 587, secure: ['1', 'true'].includes(String(env.SMTP_SECURE)), user: env.SMTP_USER, pass: env.SMTP_PASS };
    return { host: o.preset.host, port: o.preset.port, secure: !!o.preset.secure, user: env.SMTP_USER, pass: env.SMTP_PASS };
  }
};
