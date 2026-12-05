# Strážca korčuľovania – RSK Ružinov

Lokálna webová aplikácia, ktorá sleduje voľné termíny verejného korčuľovania na
<https://rezervacie.rskruzinov.sk/podujatia/1> a hneď ako sa uvoľní miesto,
rezerváciu odošle za vás.

## Spustenie

```bash
npm start
```

Otvorí sa <http://localhost:3000>. Nič netreba inštalovať — žiadne závislosti,
stačí Node.js 20+.

## Čo je v aplikácii

Všetko potrebné je na jednej stránke pri každom spustení:

1. **Kalendár** – dni sú predvolene červené (nezaujímajú ma). Kliknutím sa
   zmenia na zelené: ak sa na takom dni objaví termín a uvoľní sa miesto,
   rezervácia sa odošle. Môžete vybrať viac dní naraz.
2. **Počet osôb** – číslom nastavíte počet účastníkov; pre každého sa zobrazí
   meno, priezvisko, e-mail, telefón, mestská časť a zaškrtávacie pole
   „mladší ako 15 rokov“.
3. **Frekvencia kontroly** – koľkokrát za hodinu alebo za deň sa má dostupnosť
   overovať (prepínateľné). Oneskorenie je náhodné (±10 %), aby stránka nebola
   zaťažená.
4. **Logy** – živý záznam priebehu vpravo a súbory v `logs/`.

Tlačidlá: **Spustiť sledovanie**, **Zastaviť**, **Uložiť** (uloží nastavenia do
`config.json` bez spustenia), **Skontrolovať teraz** (jednorazové overenie).
Prepínač **Skúšobná prevádzka** odošle formulár len nanečisto.

Po úspešnej rezervácii aplikácia zapíše termín do `.state.json`, aby ho
nezarezervovala dvakrát, a potvrdenie príde na zadaný e-mail.

## Ako to funguje

Rezervačný systém je obyčajné serverové HTML, preto netreba prehliadač:

1. `GET /podujatia/1` – prečíta zoznam termínov a `voľné: N`.
2. `GET /podujatia/1/<id>` – prečíta bezpečnostný `_token` (a session cookie).
3. `POST /podujatia/1/<id>/rezervacia` – odošle formulár účastníkov.
4. Sleduje odpoveď: `alert-success` = rezervované, inak vypíše chybu servera
   (napr. `Nie je dostatok voľných miest.`) a skúša ďalej.

Na stránke rezervačného systému **nie je prihlasovanie** — formulár je verejný,
takže „prihlásenie“ tu znamená vyplnenie a odoslanie rezervácie za vás.

## Štruktúra

| Súbor | Účel |
| --- | --- |
| `server.js` | lokálny HTTP server + API + SSE |
| `watcher.js` | sledovanie, parsovanie termínov, rezervácia |
| `watch.js` | rovnaké sledovanie z príkazového riadka |
| `public/` | webové rozhranie (HTML, CSS, JS) |
| `config.json` | uložené nastavenia (vytvára ho aplikácia) |
| `logs/` | logy a odpovede servera pri pokuse o rezerváciu |

CLI: `npm run watch`, `npm run check` (jedna kontrola), `npm run dry-run`.

## Nasadenie na Vercel

Aplikácia má Vercel-kompatibilný adaptér v `api/[...route].js` a `vercel.json`.
Nasadenie: `vercel` (alebo cez GitHub). Statický frontend sa servuje z `public/`,
API z `/api/*`.

**Obmedzenie:** Vercel je serverless – dlhobežiaci watcher (sledovanie v intervale,
SSE) tam nemôže bežať. Endpoint `/api/start` vráti 501 s vysvetlením. Na Verceli
funguje načítanie termínov (`/api/slots`) a ukladanie nastavení (`/api/save`).
Pre skutočné sledovanie použite lokálne `npm start` alebo VPS/Render/Railway.

## Poznámky

- Rezervácia sa odošle až vtedy, keď sa počet voľných miest zmení oproti
  predchádzajúcej kontrole (nie pri každej kontrole).
- Po úspešnej rezervácii sa sledovanie samo zastaví a aplikácia vás upozorní
  (zelený banner, zvukové upozornenie, prípadne notifikácia prehliadača).
- Ak sa zmení HTML stránky, upravte `parseSlots` a hľadanie `_token`/`alert-*`
  v `watcher.js`.
- Úspešnú rezerváciu sa nepodarilo otestovať naozaj (v čase vývoja nebolo voľné
  miesto); chybová vetva, cookies, token a parsovanie termínov overené boli.
- Pri dlhšom behu na Windows odporúčame naplánovať `node server.js` v Task
  Scheduleri, alebo nechať okno otvorené.
