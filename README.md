# Hotel AI Visibility Platform – privátní přístup s licencí

Prodej unikátních licencí online, e-mailové potvrzení, přístupový kód a přechod na vlastní jméno a heslo.
Platforma (`private/app.html`) se zobrazí **jen přihlášeným** držitelům licence.

## Jak to funguje
1. Zákazník zadá e-mail, odsouhlasí podmínky a zaplatí:
   - **Karta / PayPal / další online metody** přes Stripe Checkout (výběr metod nastavíte ve Stripe Dashboardu),
   - **Bankovní převod**: zákazník dostane IBAN, částku a variabilní symbol e-mailem i na stránce; platbu potvrdíte vy (viz Admin).
2. Po zaplacení server vytvoří **jedinečnou licenci** a e-mailem pošle **přístupový kód** (`XXXX-XXXX-XXXX-XXXX`).
3. Zákazník se kódem přihlásí, na stránce **Účet** nastaví uživatelské jméno a heslo. **Kód přestane fungovat.**
4. Dál se přihlašuje jménem a heslem. Zapomenuté heslo: „Poslat nový kód“ na e-mail licence.

## Spuštění
```bash
npm install
cp .env.example .env      # vyplňte hodnoty
npm start                 # Node.js 20.6+
```
Bez nastaveného SMTP se e-maily jen vypisují do konzole (vhodné pro vyzkoušení).

### Nasazení
- Provozujte za HTTPS (reverzní proxy nginx/Caddy, `TRUST_PROXY=1`, `BASE_URL=https://...`). Cookie je `HttpOnly`, `SameSite=Lax`, `Secure` při https.
- Zálohujte `data/app.db` (SQLite). Na PaaS použijte trvalý disk (`DB_FILE`).
- Soubor `.env` nikdy nedávejte do gitu.

### Stripe
1. Dashboard → Settings → Payment methods: zapněte karty, **PayPal**, případně bankovní převod (SEPA) dle dostupnosti ve vaší zemi/měně.
2. Dashboard → Developers → Webhooks → endpoint `https://VAŠE-DOMÉNA/api/stripe/webhook`, události:
   `checkout.session.completed` a `checkout.session.async_payment_succeeded`. Podpisový klíč dejte do `STRIPE_WEBHOOK_SECRET`.
3. `STRIPE_SECRET_KEY` (nejdřív testovací `sk_test_...`). Licence se vydá až po potvrzení zaplacení; částka a měna se kontrolují proti objednávce.
PayPal je zde nabízen jako platební metoda uvnitř Stripe. Samostatné PayPal REST API v balíčku není.

## Měsíční předplatné 49 € (Stripe) + faktury (iDoklad) + report pro účetnictví

Plně automatický provoz: klient zaplatí na webu, účet se založí sám, každý měsíc se strhne platba, v iDokladu se vystaví uhrazená faktura, při nezaplacení se přístup pozastaví a po zaplacení obnoví. Vy dostanete měsíční e-mail s CSV.

### Prodávající
REVPAR s.r.o., IČO 28424506, DIČ CZ28424506, (sídlo a spisová značka jsou jen ve smluvních podmínkách /terms). Tyto údaje jsou v obchodních podmínkách (`public/terms.html`) a v patičce webu. Do iDokladu a Stripe zadejte stejné údaje (účet Stripe i iDoklad musí být na tuto firmu). Poznámka: v předmětu podnikání je mj. činnost poradců v oblasti výpočetní techniky a podnikatelských poradců. Zda to pro provoz SaaS stačí, potvrďte s účetní nebo na živnostenském úřadu.

### Tok
1. Klient na `/` zadá e-mail → Stripe Checkout (karta, Apple/Google Pay, **PayPal**, SEPA inkaso dle zapnutých metod). Metody se zapínají ve Stripe Dashboard → Settings → Payment methods, kód se nemění. PayPal přes Stripe podporuje opakované platby pro firmy se sídlem v ČR. Při prvním zapnutí může PayPal vyžádat doplňující údaje o firmě a opakované platby potvrdit (Stripe je u většiny účtů zapíná automaticky). PayPal poplatky se objeví v reportu Stripe, ne na faktuře Stripe. Pokud nastavujete `STRIPE_PAYMENT_METHODS`, přidejte `paypal`. Adresa a DIČ se sbírají v Checkoutu.
2. `checkout.session.completed` → vznikne licence a přijde mail s přístupovým kódem.
3. `invoice.paid` (první i každá další platba) → zapíše se platba a fronta vystaví fakturu v iDokladu a označí ji jako uhrazenou. Při chybě iDokladu se zkouší znovu (až 12×), nic se neztratí. Po vyčerpání pokusů přijde e-mail na `OWNER_EMAIL`.
4. `invoice.payment_failed` → e-mail klientovi. Stripe platbu opakuje (Dashboard → Settings → Billing → Subscriptions and emails → Retries).
5. `customer.subscription.deleted` / `unpaid` → účet se pozastaví (data zůstanou). Další zaplacená faktura účet obnoví.
6. Klient v `/account` otevře Stripe Customer Portal (změna karty, zrušení, historie plateb).
7. 1. dne v měsíci (po 5:00 UTC) odejde na `REPORT_EMAIL` report: `platby-RRRR-MM.csv` (středník, UTF-8, číslo faktury z iDokladu, základ, DPH, celkem, režim) a `vyplaty-RRRR-MM.csv` (výplaty Stripe pro spárování s bankou) + souhrn poplatků Stripe. Ručně: `GET /api/admin/payments.csv?month=2026-12` (a `&file=payouts`).

### Měny a úprava ceny
- Klient si na úvodní stránce vybere EUR, CZK nebo USD (karta, PayPal i převod). Výchozí ceny jsou 49 EUR, 1 190 CZK a 55 USD včetně DPH. Jsou to výchozí hodnoty, potvrďte nebo změňte je před spuštěním.
- Cenu měníte kdykoli: `curl -X PUT -H "Authorization: Bearer $T" -H "Content-Type: application/json" -d '{"eur":59,"czk":1390,"usd":65,"note":"Text pod cenou"}' $U/api/admin/prices` (částky v hlavních jednotkách). Nová cena platí hned pro **nové** objednávky. `GET /api/admin/prices` ukazuje aktuální ceny a historii.
- Stávající předplatitelé zůstávají na ceně, kterou si sjednali. Zvýšení pro ně: `POST /api/admin/prices/raise-existing` s `{"currency":"czk","days":30}`. Server všem v dané měně pošle oznámení (minimálně 14, výchozí 30 dní předem) a po uplynutí lhůty jim cenu zvedne, u karet a PayPalu i ve Stripe (bez doúčtování). Kdo zruší do data účinnosti, zůstane na staré ceně do konce období. Klauzule o změně ceny je v obchodních podmínkách.
- Zaváděcí cenu můžete označit textem `note` pod cenou na webu.
- Stripe: pro výplaty v CZK a USD přidejte i tyto měnové složky účtu jako výplatní účty (IBAN je u všech stejný). Pro převody v USD chodí platba přes SWIFT, QR kód v USD nemusí zahraniční banka přijmout. Pro CZK a EUR QR kódy fungují.
- iDoklad: faktury se vystavují v měně platby, kurz ČNB se bere z denního kurzovního lístku (nebo pevný `EUR_CZK_FIXED`, `USD_CZK_FIXED`).

### Platba bankovním převodem (QR kód)
- Klient vyplní fakturační údaje a e-mail, dostane QR kód (česká QR platba a SEPA QR) se správnou částkou, variabilním symbolem a zprávou `REVPAR licence <e-mail>`; totéž přijde e-mailem. Potřebujete `BANK_IBAN` (účet v EUR), `BANK_BIC`, `BANK_HOLDER`.
- Platbu spáruje server podle variabilního symbolu. Automaticky přes **Fio banku** (`FIO_TOKEN`, token jen pro čtení; kontrola každých 10 minut, jedna platba = jedna objednávka). U jiné banky potvrďte ručně: `POST /api/admin/bank/<VS>/paid` (v administraci, záložka Banka). Nezpárované příchozí platby: `GET /api/admin/bank-tx`. Okamžité spárování: `POST /api/admin/bank/poll`.
- Po zaplacení vznikne licence (nový klient) nebo se prodlouží o měsíc, vystaví se faktura v iDokladu a platba je v měsíčním reportu (sloupec `type`/`regime` stejně jako u karet).
- Převod se neobnovuje sám: 7 dní před koncem období přijde klientovi nový QR kód a variabilní symbol. Nezaplatí-li do 5 dnů po konci, přístup se pozastaví (data zůstanou). Po zaplacení se obnoví.
- **Účet REVPAR s.r.o. je u Raiffeisenbank** (3388294001/5500, IBAN `CZ5555000000003388294001`, SWIFT `RZBCCZPP`). Platby v EUR chodí na měnovou složku EUR téhož IBAN. Fio API se tedy nepoužije. Spárování: v internetovém bankovnictví exportujte pohyby na účtu do CSV a nahrajte je: `curl -X POST -H "Authorization: Bearer $T" --data-binary @pohyby.csv $U/api/admin/bank/import`. Server najde sloupce VS, částku a měnu, spáruje platby, prodlouží licence a vystaví faktury. Opakovaný import téhož souboru nic nezdvojí. Alternativně potvrdíte jednu platbu `POST /api/admin/bank/<VS>/paid`. Plně automatické párování by vyžadovalo API Raiffeisenbank (přístup s certifikátem přes jejich vývojářský portál), které zde není. Pokud ho budete chtít, napojení doplním.
- Do iDokladu zadejte tento účet jako bankovní spojení na fakturách.
- Napojení na Fio API je napsané podle dokumentace, ale bez živého tokenu netestované: před ostrým provozem zkuste testovací převod.

### Jedno zařízení na licenci
- Licence se při prvním přihlášení naváže na zařízení (prohlížeč, cookie `did`) a není přenosná. Přihlášení jinde skončí hlášením, že pro další počítač je potřeba další licence (další předplatné). Zkopírovaná session na jiném zařízení nefunguje.
- Změnu zařízení schvaluje podpora: `POST /api/admin/licenses/<id>/reset-device`. Vypnutí vazby: `DEVICE_BIND=0`.
- Omezení: vazba je na prohlížeč (jiný prohlížeč nebo smazané cookies na stejném PC se berou jako nové zařízení). Je to ochrana proti sdílení, ne absolutní zámek. Jedna e-mailová adresa může koupit více licencí.

### DPH (cena 49 € je konečná)
| Klient | Režim | Faktura |
|---|---|---|
| Česko | tuzemské plnění, 21 % vč. DPH | automaticky |
| EU firma s DIČ | přenesení daňové povinnosti, 0 % | automaticky |
| mimo EU | mimo působnost DPH, 0 % | automaticky |
| EU spotřebitel bez DIČ | OSS, sazba cílové země | **ručně**, přijde upozornění |
Sazby jsou v `billing.js` (přepsat přes `VAT_RATES_JSON`), jednou ročně je zkontrolujte. Zda je DIČ platné, ověřuje Stripe jen u části zemí, doporučuji občas zkontrolovat ve VIES. Režim a text na faktuře si nechte schválit účetní.
Vrácená platba vytvoří řádek `refund` v reportu a upozornění: dobropis vystavte v iDokladu ručně.

### Nastavení (jednorázově)
- **Stripe**: účet, ověření firmy, výplatní IBAN. Webhook `https://VAŠE-DOMÉNA/api/stripe/webhook` s událostmi `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `invoice.paid`, `invoice.payment_failed`, `customer.subscription.updated`, `customer.subscription.deleted`, `charge.refunded`. Customer Portal zapněte (Settings → Billing → Customer portal). Stripe e-maily s fakturami/potvrzeními vypněte, faktury posílá iDoklad (`IDOKLAD_EMAIL_PDF=1`) a Stripe jen strhává platby.
- **iDoklad**: Nastavení → API → vytvořit aplikaci (typ **Client Credentials**), `IDOKLAD_CLIENT_ID` a `IDOKLAD_CLIENT_SECRET`. Tarif musí mít povolené API (jinak HTTP 402). Limit je 200 požadavků/min a měsíční kvóta dle tarifu; jedna platba spotřebuje cca 6 požadavků. V iDokladu musí být nastavená číselná řada vystavených faktur a EUR.
- Do `.env` (viz `.env.example`): `PRICE_AMOUNT=4900`, `PRICE_CURRENCY=eur`, `STRIPE_*`, `IDOKLAD_*`, `SMTP_*`, `OWNER_EMAIL`, `REPORT_EMAIL`.
- **Před ostrým provozem** vyzkoušejte celý tok na Stripe testovacím režimu a na zkušební firmě v iDokladu: napojení na API iDokladu je napsané podle dokumentace v3 a testované proti simulátoru, ne proti skutečnému iDokladu. Pokud některé pole nesedí, chyba se objeví v `payments.error` a v e-mailu, platba ani účet se neztratí.

## Přístup do administrace (e-mail + heslo)
Administrace je na `/admin` a chrání ji e-mail a heslo (relace v HttpOnly cookie, SameSite=Strict, CSRF hlavička, po 5 chybách zámek na 15 minut). Token `ADMIN_TOKEN` už neexistuje.
- **První administrátor**: vytvoří ho `deploy/install.sh` pro `ADMIN_EMAIL`, nebo ručně `node --env-file=.env scripts/create-admin.js vas@email.cz`. Příkaz vypíše úvodní heslo a pokud jsou v `.env` `SMTP_USER`/`SMTP_PASS`, pošle ho e-mailem. Heslo platí **72 hodin** a po prvním přihlášení se musí změnit (min. 12 znaků).
- **Zapomenuté heslo**: `node --env-file=.env scripts/create-admin.js vas@email.cz --reset` (nové úvodní heslo, všechny relace se odhlásí).
- **Změna e-mailu a hesla**: záložka *Můj účet* (změna e-mailu vyžaduje heslo a upozorní starý i nový e-mail).

## Role, registrace pozvánkou a schvalování změn
Role v administraci (RBAC, princip nejmenších oprávnění): **Administrátor** (vše, schvaluje změny, spravuje uživatele), **Editor / moderátor** (navrhuje změny cen, parametrů a dodavatelů, které se projeví až po schválení administrátorem, zásada čtyř očí) a **Čtenář / Viewer** (jen prohlíží přehled, ceny, parametry a dodavatele bez tajných hodnot). **Tisk konfigurace** mají všechny role. Zákazníci, platby, banka a GDPR jsou jen pro administrátora.
- **Registrace jen pozvánkou**: administrátor v záložce *Uživatelé a role* zadá e-mail a roli, vznikne jedinečný odkaz (`/admin/join#…`, platí 7 dní, jedno použití, token je ve fragmentu a nedostane se do logů). Příjemce si sám nastaví heslo (min. 12 znaků).
- **Odkaz pro vás jako administrátora** (prvotní přístup): `node --env-file=.env scripts/create-admin.js vas@email.cz --invite` (volitelně `--role=editor|viewer`).
- **Žádosti o změnu**: změna editora se uloží (šifrovaně), administrátoři dostanou e-mail, schválením se změna provede pod účtem schvalujícího, vlastní změnu schválit nelze. Zamítnutí a výsledek se oznámí editorovi.
- **Audit**: pozvánky, změny rolí, žádosti a jejich vyřízení se zapisují do auditního záznamu. Změna role nebo zablokování okamžitě odhlásí uživatele a vždy musí zůstat jeden aktivní administrátor.

## Design aplikace, verze a čtvrtletní kontrola
Aplikace má verze vzhledu v rozbalovací nabídce **Design** v záhlaví: *Aurora 2026-Q4* (výchozí, nový), *Classic* (původní) a verze schválené v administraci. Volba uživatele se pamatuje v jeho prohlížeči, starší verze zůstávají v nabídce navždy.
- **Čtvrtletní kontrola** (`designs.js`): jednou za ~91 dní přečte veřejné články o designových trendech (zdroje jdou upravit v administraci, záložka *Design*), spočítá klíčová slova (glassmorphism, bento, type-first, biophilic, editorial, chrome, data-dense, přístupnost …) a porovná s katalogem předvoleb (Nordic Calm, Editorial, Chrome Night, High Clarity). Při jasně lepší shodě vznikne **návrh**: administrátorům přijde e-mail s **mockupem** v příloze a nic se nezmění, dokud administrátor v záložce *Design* nepotvrdí (volitelně jako výchozí pro všechny) nebo nezamítne.
- **Omezení**: kontrola počítá slova v článcích a vybírá z hotového katalogu; sama design nevymýšlí ani nehodnotí kvalitu. Nové předvolby do katalogu se doplňují vydáním aktualizace. Výchozí adresy zdrojů obsahují rok 2026 a časem je potřeba je aktualizovat.
- Verze z administrace obsahují jen barvy, zaoblení a písmo, každá hodnota se na serveru i v prohlížeči přísně validuje, takže nemohou do aplikace vnést kód.

## Dodavatelé třetích stran a týdenní kontrola
Záložka *Dodavatelé*: pro poštu (SMTP), platby kartou, fakturaci a banku je rozbalovací nabídka dodavatele a jeho přístupové údaje (tajné hodnoty se ukládají šifrovaně, v rozhraní se zobrazují jen jako ••••••). Změna dodavatele platí hned, bez zásahu do kódu.
- **Napojení hotové**: pošta Forpsi / Brevo / Mailgun / SendGrid / Amazon SES / vlastní SMTP, karta Stripe nebo vypnuto, fakturace iDoklad nebo ruční, banka Fio nebo ruční potvrzování.
- **V nabídce, ale vyžaduje doplnění adaptéru**: Comgate, GoPay, Mollie, PayPal, Fakturoid. Dokud adaptér nevznikne, nejdou zapnout.
- **Týdenní kontrola** (první běh po startu jen uloží výchozí stav): otestuje připojení vybraných dodavatelů, stáhne jejich ceníky/podmínky i alternativ, porovná řádky s cenami a procenty s minulým týdnem a při změně nebo výpadku pošle shrnutí na `OWNER_EMAIL` s alternativami. **Omezení**: hlásí jen změny veřejných stránek a stav připojení, výhodnost cen nehodnotí a o přepnutí rozhoduje člověk. Výchozí adresy ceníků nejsou ověřené a lze je v rozhraní upravit; stránky načítané skriptem mohou být pro kontrolu nečitelné.

## Limit zařízení a dvoufázové ověření
**Limit zařízení** (`MAX_DEVICES`, výchozí 2, `0` = bez limitu): každé přihlášení = jedno zařízení. Zařízení, které se `IDLE_DAYS` (výchozí 14) neozvalo, se nepočítá.
Když je limit dosažen, uživatel uvidí zprávu a může se přihlásit s odhlášením nejstaršího zařízení. Seznam zařízení a jejich odhlášení je na stránce **Účet**.

**Dvoufázové ověření (TOTP)**: funguje s Google Authenticator, Microsoft Authenticator, Authy, 1Password a podobnými.
- Zapíná se na stránce Účet (QR kód + ruční klíč). Po zapnutí se zobrazí **8 jednorázových záložních kódů** (jen jednou).
- Vyžaduje se při přihlášení jménem a heslem **i kódem z e-mailu**, takže obnova hesla přes e-mail 2FA neobejde.
- Každý 6místný kód jde použít jen jednou (ochrana proti zopakování). Po 5 chybných pokusech se přihlášení zamkne.
- `REQUIRE_2FA=1`: do platformy se nikdo nedostane, dokud 2FA nezapne (a nelze ho vypnout).
- Tajný klíč každého uživatele je v databázi šifrovaný (AES-256-GCM) klíčem `SECRET_KEY` (nebo souborem `data/secret.key`). **Zálohujte ho spolu s databází**, bez něj nejdou 2FA tajemství přečíst.
- Uživatel bez telefonu i záložních kódů: `curl -X POST -H "Authorization: Bearer $T" $U/api/admin/licenses/ID/reset2fa` (vypne 2FA a odhlásí všechna zařízení).

## Vlastní prompty a denní režim
**Dotaz před spuštěním skenu:** tlačítko „Run scan“ nejdřív otevře okno, kde lze zvolit zdroj promptů:
- **Automaticky** (výchozí, pokud nic nedefinujete): prompty se generují jako dosud.
- **Jen moje prompty**, nebo **moje prompty doplněné automatickými** do zadaného počtu (1–10 000).
- **Segmenty:** Couple, Family, Business, Budget a vlastní (název + popis, např. Seniors). Popis se dosazuje do promptů a podle segmentu se seskupují výsledky v reportu.
- **Jednoduché prompty:** jedna otázka na řádek, `{city}` a `{segment}` se doplní.
- **Multiparametrické prompty:** šablona s parametry `{nights}`, `{budget}` apod. a hodnoty ve tvaru `nights=2, 3, 5`. Každá kombinace je samostatný prompt, `{segment}` se rozbalí přes všechny zvolené segmenty.
- Nevyplněný parametr spuštění zablokuje (aby se na placené API neposílaly nedokončené dotazy). Před spuštěním je vidět počet požadavků a náhled promptů.
- Znění použitých promptů zůstává u každého přehledu v reportu a v exportu CSV.

**Denní / noční režim:** přepínač „Day / Night“ v horní liště. Noční režim je černý se zlatým akcentem, denní slonová kost s černou. Volba se pamatuje v prohlížeči. Tisk do PDF je vždy světlý, bez ohledu na zvolený režim.

## Bezpečnost (co je implementováno)
- Kódy ukládány jen jako SHA-256; hesla jako scrypt se solí; session tokeny hashované v DB.
- Omezení počtu pokusů (přihlášení, nákup, obnova), ochrana proti CSRF (hlavička + JSON), generická odpověď u „zapomenuté heslo“.
- Webhook ověřuje podpis Stripe; vydání licence je idempotentní (jedna licence na objednávku).
- Změna hesla odhlásí ostatní zařízení; zrušená licence okamžitě ztratí přístup.

## Co v balíčku NENÍ (doplňte před ostrým provozem)
- **Daně a faktury**: DPH/OSS, daňové doklady (Stripe Tax/Invoicing nebo účetní systém), automatické párování bankovních plateb.
- **Právní texty**: `public/terms.html` je zástupný text (obchodní podmínky, GDPR, odstoupení od smlouvy u digitálního obsahu).
- Administrační webové rozhraní (správa je zatím přes API/curl) a SMS nebo e-mailové 2FA (je jen aplikace Authenticator).
- Texty stránek jsou česky, upravte v `public/*.html`.
- Platforma ukládá API klíče zákazníků jen v jejich prohlížeči; server je nevidí.

## Modely, nápověda a jazyky aplikace

- U každého LLM je rozbalovací seznam modelů (OpenAI GPT-6.2 Astra/Sol, GPT-6.1 Terra, GPT-6 Luna; Gemini 3.6 Flash, 3.5 Flash, 3.5 Flash-Lite, 3.1 Pro preview; Perplexity Sonar, GLM-5.3, GLM-5.3 Flash, Kimi K3; Claude Sonnet 5.5, Opus 5.5, Haiku 5.5, Fable 5.2) a pole jen pro API klíč. Volba „Jiný“ umožní zadat vlastní ID modelu.
- Perplexity používá Agent API (`/v1/agent`); původní `chat/completions` a Gemini 2.5 už nefungují.
- Ikona ⓘ u každé položky rozbalí: co zadáváte, co se měří, jak to zadat.
- Jazyk celé aplikace (cs, en, de, fr, it, pl, hu, sk, sl, hr, ru, uk) se volí v záhlaví a pamatuje se v prohlížeči.
- Konkurenti se zadávají do samostatných políček (přidat/odebrat/upravit, uložit tlačítkem Uložit hotel).

## Prompt ve výsledcích a nápověda ke zprávám

- V tabulce „Jednotlivé běhy“ je nový sloupec **Otázka (prompt)** vedle sloupce **Odpověď**: je vidět přesné znění odeslaného promptu i vrácená odpověď modelu.
- Karty na záložkách Zmínky, Vnímání, Historie a report mají vlevo od nadpisu ikonu ⓘ s popisem: co karta ukazuje, jak se měří a jak ji číst (ve všech 12 jazycích).

## Barvy grafů a přehled pozic

- Každý hotel má v grafech (trend, vnímání, radar, srovnání, žebříček) vlastní kontrastní barvu z plné škály; stejný hotel má stejnou barvu ve všech grafech.
- Karta Zmínky ukazuje všechny dosažené pozice (#1, #2, #3, #4, #5 … a „Neuveden“) jako barevný pruh i dlaždice s počtem a podílem.
- „Hotely, které AI doporučují“ vždy začíná sekcí „Váš set“: měřený hotel (★) versus konkurenti a jejich pořadí mezi všemi hotely uvedenými AI; pod ní jsou další hotely.

## MCP server hotelu a agentní srovnání

- V Nastavení je karta „MCP server vašeho hotelu“: rozbalovací nabídka **Quinta (quinta.im) · Q-MCP** nebo **Jiný MCP server (zadat ručně)**; lze přidat více serverů. Zadává se URL (Streamable HTTP), název hlavičky (výchozí Authorization) a token/API klíč. Tlačítko „Test připojení“ načte seznam nástrojů.
- Quinta nezveřejňuje jednotnou adresu: MCP URL a API klíč si hotel vytváří v konzoli Quinta (console.quinta.im/channel/mcp) a vkládá je sem.
- Aplikace volá jen nástroje, které zaškrtnete. Nástroje s názvy rezervace/zápisu (book, reserve, waitlist, opt-in, collect, send, create, update, delete, cancel, pay…) se nikdy nevolají.
- U skenu volba „Agentní srovnání (MCP)“ přidá druhý průchod nad prvními N prompty: (a) „data v promptu“ – aplikace přečte data z MCP a vloží je do promptu (všechny 4 modely), nebo (b) „model volá server sám“ – nativní MCP konektor OpenAI a Claude (server musí být veřejně dostupný; Gemini a Perplexity dostanou data v promptu).
- Karta v reportu „Zobrazení pro člověka vs AI agent (MCP)“ porovnává viditelnost, pozici a počet faktů z vašich dat v odpovědích (zobrazení vs agent), po modelech i proti konkurentům, a ukazuje načtená data a odpovědi agenta.
- Přístupové tokeny se ukládají jen v prohlížeči (localStorage `hav_mcp`), ne do historie skenů ani do exportu.
- Prohlížeč smí volat MCP server jen když povoluje CORS; jinak je potřeba server povolit nebo použít nativní režim.

## Vlastní prompty uložené po řádcích

- V Nastavení (karta 3) je sekce „Vaše vlastní prompty (uložené)“ zvlášť pro jednoduché a multiparametrické prompty. Každý prompt je samostatný řádek, který lze upravit, uložit tlačítkem Uložit, vypnout („Použít ve skenech“) nebo smazat.
- Více promptů se přidá najednou: jeden prompt (u multiparametrických jedna šablona) na řádek a tlačítko Přidat. Hodnoty parametrů (nights=2, 3, 5) se zadají jednou a platí pro všechny právě přidané šablony.
- Prompty se ukládají v prohlížeči a jsou stejné jako v dialogu před skenem; vypnuté řádky se do skenu nezahrnou.

## Zabezpečení rozhraní a MCP

- **MCP jako černá skříňka:** aplikace nikdy nezobrazuje ani neukládá obsah MCP serveru (žádné názvy nástrojů, fakta ani náhled dat; v historii skenů jsou jen počty a metriky).
- **Jen lokální server:** povoleny jsou adresy localhost, 127.x, privátní sítě a *.local (HTTP i HTTPS). Vzdálený HTTPS server je blokován, dokud ho u konkrétního serveru výslovně nepovolíte. Žádné cookies, žádný referrer.
- **Šifrovaný klíč:** token MCP se v prohlížeči ukládá šifrovaně (AES-GCM, neexportovatelný klíč vázaný na zařízení v IndexedDB), ne jako prostý text.
- **Minimální přenos dat:** do každého promptu se vloží jen datové body, které odpovídají jeho znění, nejvýše tolik, kolik nastavíte (výchozí 12). Volají se jen nástroje pro čtení; rezervační a zapisovací nástroje se nikdy nevolají.
- **Odrazující ochrany rozhraní:** vodoznak s kódem relace a datem, zákaz výběru textu, kopírování, kontextové nabídky a přetahování mimo vstupní pole, rozmazání obsahu při ztrátě fokusu a po PrintScreen, zmenšený kód. Server přidává hlavičky proti vložení do rámu a načítá aplikaci až po přihlášení bez cache.
- **Limity:** prohlížeč nemůže screenshot ani kopii zabránit (snímek obrazovky pořízený systémem nebo telefonem, vývojářské nástroje); kód běžící v prohlížeči nelze zcela utajit. Tyto prvky jsou odrazující a vodoznak umožňuje dohledat zdroj úniku. Skutečnou ochranu dává licence, přístup až po přihlášení a ponechání citlivé logiky na serveru.

## Značka hotelAI.cz
Logo hotelAI.cz (znak „H“ z dvou věží hotelu s jiskrou AI + nápis) je v záhlaví aplikace, v tiskové hlavičce reportu, v patičce i na stránkách platformy; je také favicon. Vodoslovo na stránce zní „hotelAI.cz · <ID relace> · <datum>“. Patička: „hotelAI.cz · Licencováno pro REVPAR s.r.o. · DIČ CZ28424506 · © REVPAR s.r.o. Všechna práva vyhrazena.“ Zdroj loga: `public/favicon.svg`.

## Nasazení na server a perzistence dat (nové)

**Data v databázi.** Hotely, skeny, historie a vlastní prompty se po přihlášení synchronizují do tabulky `app_state` (SQLite, jedna řádka na účet, `GET/PUT /api/state`). API klíče poskytovatelů a MCP tokeny se **nikdy** neposílají na server – zůstávají jen v prohlížeči. Při přepnutí na jiný účet v témže prohlížeči se místní klíče smažou. Volba služby pro generování promptů se ukládá ve stavu účtu. Výchozí režim je lokální Prelude 9B Q3_K Medium (API model ID `prelude`); adresa API a název modelu jsou pouze v serverovém `.env` (`PROMPT_API_BASE_URL`, `PROMPT_MODEL`). Jde o OpenAI kompatibilní endpoint (např. `http://macmini:1234/v1`); použijte hostname dosažitelný ze serveru, nikoli `127.0.0.1`. Prohlížeč volá přihlášené API HotelAI a nikdy se nepřipojuje přímo k lokálnímu modelu. V režimu „veřejný AI provider“ se generovací požadavek odešle do vybraného poskytovatele pomocí jeho API klíče uloženého pouze v prohlížeči. Volba generátoru nemění měření: hotové prompty se stále posílají do zapnutých externích modelů. Souhrn Quinta poptávky a volitelné příklady zpráv hostů jsou součástí synchronizovaného stavu účtu; před vložením příkladů odstraňte osobní údaje. Stav účtu je na serveru šifrovaný.

**Instalace na Ubuntu/Debian jedním příkazem** (Node 22, Nginx, systemd, Let's Encrypt, firewall, denní záloha DB):

    sudo DOMAIN=app.example.com ADMIN_EMAIL=vy@example.com ./deploy/install.sh

Bez `DOMAIN` poběží na `http://<IP serveru>`. Instalátor vygeneruje `.env` (práva 600, tajné klíče), vytvoří účet `admin` se silným heslem (vypíše se jednou) a spustí službu `hotel-ai`.

**Docker:** `cp .env.example .env` (nastavte `DOMAIN`), pak `docker compose up -d --build` (Caddy zajistí HTTPS).

**Další účty:** `sudo -u hotelai env DB_FILE=/opt/hotel-ai/data/app.db node scripts/create-account.js <uživatel> <email> [heslo]`. Kontrola běhu: `/healthz`. Po výměně `private/app.html` spusťte `node scripts/patch-app.js`.

Poznámka: databáze je SQLite (vhodná pro jednu instanci a stovky účtů); PostgreSQL nebyl nutný.

## Profil hosta (Google) – volitelná personalizace

V Nastavení je karta „Guest profile (Google)“. Host (majitel účtu Google) se s vlastním OAuth Client ID přihlásí a aplikace v prohlížeči z **kalendáře** (místa a délky cest) a z **hlaviček Gmailu** (jen odesílatelé rezervačních potvrzení) odvodí několik hrubých rysů, např. „Frequently travels to: Wien, Berlin“. Rysy lze zkontrolovat a upravit; teprve ty se přidají k promptům v „personalizovaném průchodu“, jehož výsledek se v reportu porovná s obecnými odpověďmi. Surové e-maily, události a transakce se neukládají ani neposílají poskytovateli AI; přístupový token se po odvození hned odvolá a zůstává jen v paměti. Rysy se ukládají do sessionStorage (po zavření karty zmizí), na zařízení jen na výslovnou volbu, a **nikdy se nesynchronizují na server**.

Nastavení Google: v Google Cloud Console vytvořte OAuth Client ID (Web), přidejte svou doménu mezi Authorized JavaScript origins a scope `calendar.readonly` / `gmail.readonly`. Gmail scope je „restricted“ – pro cizí uživatele vyžaduje ověření aplikace Googlem; do té doby fungují testovací uživatelé. Přihlášení Google nefunguje ze souboru `file://`, jen přes https nebo http://localhost. Google nenabízí API pro platební transakce – rozpočet se zadává ručně.

## Administrace (`/admin`)
Přihlášení e-mailem a heslem (viz výše). Záložky: Přehled (stav napojení, MRR), Dodavatelé, Ceny, Parametry, Zákazníci, Platby a faktury, Banka, Testování, Můj účet.
- **Parametry** (24 hodnot) se ukládají do databáze (tabulka `settings`, klíče `p:NAME`), platí okamžitě bez restartu a mají přednost před `.env`. U každého je ⓘ s vysvětlením „co to je“ a „co změna způsobí“. Tlačítko Obnovit smaže hodnotu z administrace. Tajné klíče (Stripe, iDoklad, SMTP heslo) se nastavují v záložce Dodavatelé.
- **Testování**: odkazy na zákaznickou cestu s předvyplněným e-mailem (`/?email=patricny@gmail.com&cur=czk`), postup, testovací karty Stripe, simulace přijetí platby převodem, posun konce období, spuštění kontroly (upomínka/pozastavení), smazání testovacích dat. Nástroje fungují jen pro e-maily v parametru `TEST_EMAILS` (výchozí patricny@gmail.com).
- Pro test kartou použijte ve `.env` testovací klíče Stripe (`sk_test_…`) a testovací webhook; s ostrým klíčem by platba byla skutečná.

## E-maily na doméně hotelai.cz
| Adresa | K čemu slouží | Kde je nastavená |
|---|---|---|
| `noreply@hotelai.cz` | jediný odesílatel e-mailů aplikace (kódy, faktury, QR platby, upozornění klientům); nikdo ji nečte | `SMTP_USER`, `MAIL_FROM` |
| `support@hotelai.cz` | podpora zákazníků a ochrana osobních údajů; je v Reply-To všech e-mailů aplikace, takže odpovědi klienta přijdou sem | `SUPPORT_EMAIL`, podmínky |
| `sales@hotelai.cz` | obchod, objednávky, platby převodem, měsíční report plateb pro účetnictví | `SALES_EMAIL`, `REPORT_EMAIL` |
| `info@hotelai.cz` | obecný veřejný kontakt na webu | `INFO_EMAIL`, úvodní stránka |
| `patricny@hotelai.cz` | provozovatel: varování o fakturaci, nedoplatcích, vrácených platbách | `OWNER_EMAIL` |
| `postmaster@hotelai.cz` | správa schránek u Forpsi a technické zprávy (DMARC reporty, doručení); do aplikace se nezadává | DNS `_dmarc` |

- Heslo schránky `noreply@` patří jen do `SMTP_PASS` v `.env` na serveru. Server SMTP: `smtp.forpsi.com`, port 587 (STARTTLS), přihlášení stejné jako u příchozí pošty. Testovací schránka pro zkoušení je `patricny@gmail.com` (jen testovací centrum).
- DNS (u Forpsi) musí obsahovat: MX záznamy poskytovatele schránek; JEDEN SPF záznam (TXT) pro schránky i případnou SMTP službu; DKIM; DMARC (`_dmarc` TXT, začněte s `v=DMARC1; p=none; rua=mailto:postmaster@hotelai.cz`). Dokud DKIM u Forpsi nemá platný klíč, hrozí spam; ověřte v Roundcube/mail-tester a případně přidejte SMTP službu s vlastním DKIM (např. Brevo).
- Bez SPF/DKIM končí e-maily ve spamu.


## Zabezpečení dat (MCP a aplikace)

**V aplikaci** (karta „Zabezpečení a ochrana dat z MCP“):
- Volají se pouze nástroje MCP určené ke čtení (`readOnlyHint`, jinak jen jména typu get/list/search…). Zápisové nástroje, nepovolené metody protokolu i `delete/update/book…` jsou blokovány přímo v kódu; každý přístup se zapíše do místního logu.
- Token k MCP se ukládá šifrovaně (AES-GCM, neexportovatelný klíč v prohlížeči) a posílá se jen na váš MCP server. Poskytovatelům AI ani na tento server se nikdy neposílá (přímé připojení MCP u poskytovatelů je odstraněno).
- Vzdálený MCP vyžaduje HTTPS, prosté HTTP jen pro localhost, URL s heslem se odmítne.
- Data načtená z MCP jsou jen v paměti během skenu; jejich obsah se neukládá na server. Webové vyhledávání je u požadavků s daty z MCP vypnuté, OpenAI požadavky mají `store:false`. To se liší od ručně vloženého souhrnu Quinta a ukázek zpráv hostů: ty jsou uložené v zašifrovaném stavu účtu, aby nastavení a analýza zůstaly synchronizované.
- Skenování s daty z MCP je zablokované, dokud uživatel nepotvrdí, že jeho AI účty jsou placené API s vypnutým trénováním (nelze to z aplikace ověřit).

**Na serveru:**
- Uložený stav účtu se v databázi šifruje (AES-256-GCM) a tajné klíče (`tok`, `token`, `authorization`, …) se ze stavu odstraňují i při pokusu je poslat.
- Bezpečnostní hlavičky: striktní CSP, HSTS (za HTTPS), COOP/CORP, zákaz vložení do rámu, `no-store` pro aplikaci a API, zákaz indexace.
- **Nastavte `SECRET_KEY` v `.env`** (instalační skript ho vygeneruje) a zálohujte ho odděleně od databáze; bez něj nelze data přečíst.

**Co se technicky zajistit nedá:** text, který se v promptu odešle modelu, zpracovává jeho poskytovatel (platí jejich podmínky); kdo data vidí na obrazovce, může je opsat nebo vyfotit. Ochrana proti tomu je smluvní a organizační (placené API s vypnutým trénováním, omezení přístupů, přístupový token MCP jen pro čtení, vydaný přímo na straně MCP serveru).

## GDPR: export a výmaz klienta (administrace → Zákazníci)
- **GDPR export**: stáhne JSON se všemi údaji klienta (účet, objednávky, platby, relace, data aplikace). Hesla a tajemství 2FA se neexportují.
- **GDPR výmaz** (nevratný, vyžaduje opsat e-mail klienta): smaže data aplikace a relace, heslo, kód, 2FA, vazbu na zařízení; e-mail nahradí anonymním `erased-ID@erased.invalid`; zruší licenci; smaže zákazníka ve Stripe. Účetní doklady (platby/faktury) se ze zákona ponechají, e-mail u nich se ale odstraní; volitelně lze anonymizovat i jméno, adresu a DIČ na lokálních záznamech.
- Každý export a výmaz se zapíše do tabulky `gdpr_log` (bez osobních údajů).
- Ručně: kontakt v iDokladu, zálohy databáze (přepíší se v rámci rotace), korespondence ve schránkách. Žádost vyřiďte do 1 měsíce.

## Registrace a bezplatné testy
- `/register` – formulář (hotel, fakturační údaje, fakturační e-mail, kontaktní e-mail, souhlasy). Nový uživatel dostane `TRIAL_TESTS` (výchozí 3) bezplatné testy; potvrzení s přístupovým kódem jde e-mailem.
- Test = jedno spuštění skenu (`POST /api/trial/consume`). Po vyčerpání vrací 402 a aplikace odkáže na `/account`, kde se platí kartou nebo převodem; platba povýší stejnou licenci na `paid` a faktura se vystaví automaticky na fakturační e-mail.
- E-mail se používá jen pro provoz služby, podporu a faktury; žádná obchodní sdělení, databáze se nepředává třetím stranám (uvedeno ve formuláři, v e-mailu, v podmínkách).
- Pozor: limit je vynucen čítačem na serveru volaným z klienta; zkušený uživatel jej může obejít úpravou JS. Pro tvrdé vynucení by se skeny musely spouštět přes server.

## Zabezpečení (doplněk)
- Admin vyžaduje 2FA (TOTP) – `ADMIN_REQUIRE_2FA=1`.
- Odchozí požadavky watcheru a design-checku jdou přes `safefetch.js` (jen https, blokace privátních IP, ruční redirecty).

## Odkazy na doplnění kreditu
- Když model (OpenAI, Anthropic, Gemini, Perplexity) ohlásí nedostatek prostředků/kvóty (HTTP 402, `insufficient_quota`, „credit balance is too low“ apod.), aplikace ve všech sekcích (skeny, sledování, percepce, MCP…) ukáže hlášení s odkazem na doplnění a červený pruh nahoře.
- Adresy jsou v `topup.js` (výchozí) a upravují se v administraci: Dodavatelé → Odkazy na doplnění kreditu (jen https na doméně dodavatele).
- Týdně (`topup.js`) se každý odkaz ověří: https, konec na doméně dodavatele, odpověď bez 404/5xx. Stránky za přihlášením nejdou bez účtu přečíst – stav „vede na přihlášení“ znamená jen, že odkaz žije. Při chybě jde e-mail majiteli a aplikace u odkazu zobrazí upozornění. Veřejné API: `GET /api/topup`.

## Verze 24: virtuální oblast skenu, hebrejština a arabština, nápověda u všech polí

- **Oblast skenu (virtuální poloha):** v kartě Hodiny a časové pásmo je volba „Skenovat z jiné oblasti“ (USA, Německo, Japonsko, Čína + domovské země všech jazyků včetně Izraele, Saúdské Arábie a SAE). Do webového vyhledávání OpenAI a Anthropic se posílá `user_location`, ostatním modelům věta „The user is located in …“. Oblast se ukládá ke každému skenu a vypisuje v reportu.
- **Skutečná IP adresa se nemění** (webová stránka to neumí). Pro odpovědi zpoza místní IP je potřeba VPN nebo proxy na zařízení.
- **Hebrejština a arabština** v celé lokalizaci (RTL, překlady rozhraní, šablony promptů, názvy měst). Texty nápovědy přidané v této verzi mají překlad jen do cs, he, ar; ostatní jazyky zatím anglicky.

## Verze 25: automatické prompty ze schema.org webu hotelu

- V sekci „Otázky a atributy“ jsou u jednoduchých i multiparametrických promptů volby „Psát prompty z dat schema.org mého webu“ (výchozí stav zapnuto).
- Server čte JSON-LD z úvodní stránky domény hotelu a až 3 stránek o pokojích/nabídkách (`GET /api/schema`, jen pro přihlášené, přes SSRF-safe `safefetch`, limit 30/h). Aplikace z dat vybere fakta (vybavení, hvězdičky, domácí mazlíčci, pokoje, nabídky), vynechá adresu, telefon, e-mail, URL a názvy hotelů.
- Z faktů se píší otázky bez názvu hotelu; stejné otázky se pak měří pro hotel i všechny konkurenty ze setu. Když web data nemá, použijí se běžné automatické prompty a důvod se zapíše do logu.
- Ve standalone HTML (bez serveru) prohlížeč cizí web obvykle nepřečte (CORS), proto je pole pro ruční vložení JSON-LD.

- v26: prompty z MCP jsou skutečně volitelné (bez připojeného MCP se přeskočí a použije se schema.org); volby schema.org se ukládají.

- v27/28: čtečka schema.org toleruje chybný JSON-LD (čárky na konci, komentáře, CDATA), bere i vybavení (Restaurant, ParkingFacility, ChildCare, OfferCatalog, FAQPage, ImageObject), čte až 5 podstránek a při neúspěchu napíše přesný důvod.

- v29: Poznatky z AI: Mezery versus náskoky (až 10 + 10 příkladů) a podsekce definice USP s výstupním sdělením (kopírovatelné).

- v30: tabulka Historie skenů se netiskne a není v PDF reportu.

## Verze 31 (2026-12-08)
- Tabulka cen modelů (k 2026-12-08) a doporučené modely (nejlepší poměr cena/výkon: GPT-6 Luna, Gemini 3.5 Flash-Lite, Perplexity Sonar, Claude Haiku 5.5) zvýrazněné zeleně se štítkem „Doporučeno“; kontrola při každém startu (stáří tabulky > 90 dní, doporučený model chybí u klíče); tlačítko „Použít doporučené modely“.
- Odhad nákladů scanu (tokeny + poplatek za webové vyhledávání) a varování, když se nastavení liší od předchozího scanu (modely, web, region).
- Ceny je nutné občas ověřit u poskytovatelů (watch.js hlídá změny týdně).

## Verze 32 (2026-12-08)
- Exporty (CSV scanu, CSV promptů, tištěný/PDF report) jsou v jazyce aplikace: hlavičky sloupců, typy promptů, typy odkazů, ano/ne, časy a názvy zemí; CSV s UTF-8 BOM (správná diakritika, hebrejština, arabština v Excelu), název souboru nese kód jazyka; PDF zachovává směr písma (RTL u he/ar).
- Texty vygenerované modely (doporučení, příklady promptů) zůstávají v jazyce, ve kterém byl prompt odeslán.

## Verze 33 (2026-12-08)
- Texty psané AI modely (silné a slabé stránky, USP, srovnání s konkurencí, vnímání) se při jiném jazyce aplikace automaticky překládají nejlevnějším zapnutým modelem s klíčem (dávky po 30, cache v prohlížeči podle jazyka). Prompty zůstávají v původním jazyce a znění. Bez klíče se zobrazí originál a upozornění.

## Verze 34 (2026-12-08)
- Překlad textů od AI je spolehlivější: opakuje se po zadání klíče, tisk/PDF počká na dokončení překladu, nové scany žádají modely rovnou o text v jazyce aplikace (silné/slabé stránky, vnímání).

## Verze 35 (2026-12-08)
- Hlavička AI Visibility reportu uvádí použité modely (poskytovatel + ID modelu), stav webového vyhledávání a model pro vnímání, vždy podle uloženého scanu.

## Verze 36 (2026-12-08)
- Profil hosta: kromě Google lze připojit Microsoft Outlook (Outlook e-mail + kalendář přes Microsoft Graph, MSAL.js v2.38.3 z jsDelivr). Oprávnění Calendars.Read a Mail.ReadBasic (odesílatel a předmět, nikdy tělo zprávy); stejné odvození hrubých rysů v prohlížeči a uvolnění přístupu. Je třeba vlastní registrace aplikace v Microsoft Entra (typ SPA, redirect URI = adresa aplikace, účty v jakékoli organizaci i osobní).
- server.js: pro cestu /app povoleny skripty accounts.google.com a cdn.jsdelivr.net, rámy přihlášení a COOP `same-origin-allow-popups` (bez toho přihlašovací okna Google/Microsoft v platformě nefungovala).

## Verze 37 (2026-12-09)
- schema.org: srozumitelná chyba, když aplikace nedosáhne na server (otevřená jako lokální soubor / server offline) vs. když server web nepřečetl; návod s řádkem pro konzoli (F12), který zkopíruje JSON-LD včetně dat přidaných JavaScriptem; pole pro vložení přijme víc bloků najednou (i s <script> značkami).

## Verze 38 (2026-12-09)
- schema.org prompty: když web nemá použitelné JSON-LD (prázdný blok, jen @context, JSON zakódovaný jako řetězec), server dál čte microdata (itemprop) a text webu (titulek, popis, nadpisy, seznamy, odstavce z domovské stránky a až 5 podstránek); aplikace z toho odvodí datové body a upozorní, že nejde o schema.org. Chybová hláška ukáže ukázku nalezených dat.

## Verze 39 (2026-12-09)
- Oprava: JSON-LD ve formátu `@graph` (Yoast, WordPress a většina CMS, např. baume-hotel-paris.com) se přeskakoval, protože se vynechávaly všechny klíče začínající `@`. Nyní se `@graph` čte, takže se najdou Hotel, HotelRoom, Restaurant, vybavení atd.

## Verze 40 (2026-12-09)
- schema.org: pokoje (HotelRoom/Suite/Accommodation) se shrnou do jednoho datového bodu „Název (m², kapacita, vybavení, počet ložnic…)“; hodnoty `http://schema.org/True`, počty (PropertyValue), plocha (MTK/FTK) a obsazenost (QuantitativeValue) se čtou správně; technické klíče (availability, businessFunction, unitCode, numberOfRooms…) se přeskakují. Ověřeno na struktuře OfferCatalog webu baume-hotel-paris.com.

## Verze 41 (2026-12-09)
- schema.org: LocalBusiness, VideoObject a ItemList (např. baume-hotel-paris.com) se čtou čistě: zákaz kouření / zvířat jako věta, jazyky obsluhy („staff speaks …“), popisy položek seznamu; šum (otevírací doba, statistiky videa, kontaktní typy, sociální sítě) se přeskakuje.

## Verze 42 (2026-12-09)
- schema.org: ChildCare/LocalBusiness s dlouhým seznamem vybavení a FAQPage (baume-hotel-paris.com): zjistí se jen vybavení s hodnotou True, publikum jako „suited for …“, check-in/out, počet pokojů, hvězdičky; FAQ odpovědi se používají jen krátké (≤160 znaků, bez e-mailů); časové pásmo, hodnocení, duplicitní typy a jméno „Kids Club“ při `Kids club: False` se vynechají. Pravidla jsou jazykově nezávislá: ano/ne hodnoty (oui/non, ja/nein, sí/no, tak/nie, да/нет, نعم/لا …), rozpor typu a vybavení se porovnává podle shody názvů bez diakritiky, časové pásmo se pozná podle hodnoty (Europe/Paris, UTC+1), čísla se vypisují jako „název: hodnota“.

## Verze 43 (2026-12-09)
- Španělština (es) v celé aplikaci: 1046 textů rozhraní včetně nápovědy, metodiky, exportů CSV a hlaviček reportu, výběr jazyka „Español“, formát data a čísel es-ES, překlad textů psaných AI do španělštiny, španělské názvy měst v hodinách, výchozí časové pásmo Europe/Madrid a nový virtuální region „Španělsko · Madrid“ pro scan. Prompty ve španělštině aplikace měla už dříve. Veřejné stránky serveru (přihlášení, účet) zůstávají jen česky jako dosud.
- Poznámka: překlad je strojový, před nasazením pro hotely ve Španělsku/Latinské Americe ho nechte zkontrolovat rodilým mluvčím.

## Verze 44 (2026-12-09)
- Testerské účty: `kind='tester'` (bez platby, bez limitu scanů, bez vazby na zařízení, bez limitu přihlášených zařízení, bez povinného 2FA). Vytvoření/obnova účtů tester1–tester5: `node --env-file=.env scripts/create-testers.js [--reset] [heslo1 … heslo5]` (spustit až po restartu nové verze serveru). Odebrání: v administraci licenci zrušit (revoke) nebo `UPDATE licenses SET status='revoked' WHERE username LIKE 'tester%'`.
