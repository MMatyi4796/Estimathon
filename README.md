# Estimathon – élő játék

Webes felület egy klasszikus, 13 kérdéses [Estimathonhoz](https://estimathon.com/how-to-play): a csapatok a saját telefonjukról adják be az intervallumaikat, azonnal megtudják, hogy helyes-e a tippjük, a kivetítőn pedig élő ranglista fut.

- **Frontend:** statikus oldalak (`web/`), GitHub Pages-en
- **Backend:** Supabase (ingyenes csomag), PostgreSQL függvényekkel (`supabase/schema.sql`)
- **Nyelv:** magyar (a szövegek a `web/js/lang/hu.js`-ben vannak, új nyelv ugyanígy felvehető)

## Szabályok, ahogy az app kezeli őket

- 13 kérdés, csapatonként 18 lap, 30 perc (a játék létrehozásakor átállítható).
- Egy tipp egy `[min ; max]` intervallum, pozitív számokkal. Helyes, ha a pontos érték benne van, a határokat is beleértve.
- **Pontszám = (10 + Σ max/min a helyes válaszokra, hányadosonként 4 tizedesjegyre lefelé vágva) × 2^(hibás vagy hiányzó válaszok száma)**. A kisebb a jobb. A hányados nem egész: pl. [1500 ; 4300] → 2,8666.
- A játék vége után a kivetítőn és a szervezői oldalon megjelenik az eredménytábla (csapatok × kérdések): zöld = helyes, piros ✗ = hibás, – = nem volt tipp.
- Újraleadásnál az új tipp felülírja a régit, és ez is egy lapnak számít.
- Beadás után a csapat azonnal látja, hogy helyes-e a tippje, és mennyi a max/min hányados. Más csapatok tippjeit senki sem látja, a pontszámokat viszont mindenki.
- Legfeljebb 10 csapat lehet, és indítás után új csapat már nem csatlakozhat. Az idő lejártával a szerver magától lezárja a játékot.

## Oldalak

| Oldal | Kinek | Mit csinál |
|---|---|---|
| `admin.html` | szervező | belépés kulccsal, kérdéssor (JSON) betöltése, játék létrehozása, indítása, lezárása, csapatok eltávolítása |
| `board.html?g=KÓD` | kivetítő | indulás előtt regisztrációs QR és a csatlakozott csapatok; játék közben óra, élő ranglista, a csapatlap és a kérdéslap QR-je; a végén végeredmény és a megoldások felfedése kérdésenként (→ / szóköz) |
| `index.html?g=KÓD` | csapatok | csatlakozás csapatnévvel |
| `team.html?g=KÓD` | csapatok | csapatlap: tippek beadása, visszajelzés, pontszám, lapok, ranglista; csapattárs-link vagy QR, hogy a csapat több telefonról is beadhasson |
| `questions.html?g=KÓD` | bárki | csak a kérdések, bármennyi eszközön (indulás előtt üres) |

A számok magyarul is beírhatók: `1500`, `1 500`, `2,5`, `1.234,5`, `4,3e19`, `4,3·10^19`, `4,3×10¹⁹`, `9,5 millió`, `3 milliárd`. Beadás előtt látszik, hogyan értelmezte a gép a számot, és mennyi lesz a hányados.

## Biztonság: miért nem lehet csalni

- A helyes válaszok csak az adatbázisban vannak, az `est` sémában, amit az API nem ér el. A kliens kizárólag a `public` sémában lévő függvényeket hívhatja (`get_game`, `join_game`, `get_team`, `submit_answer`, `admin_*`). A válaszokat csak a játék vége után adják ki, a felfedéshez.
- A beadást, a helyesség ellenőrzését, a pontozást, a 18 lapos korlátot és az időkorlátot az adatbázis-függvény végzi, zárolással, így egyszerre több telefonról beküldött tippekkel sem lehet túllépni a 18 lapot.
- Minden szám pontosan, `numeric` típusként van tárolva és összehasonlítva. A `43252003274489856000` sem kerekedik el, ezért a kérdéssort az admin felület szövegként küldi fel.
- A csapatokat egy véletlen token azonosítja (az adatbázisban csak a hash-e van meg). A szervezői kulcsból is csak a hash-t tároljuk.
- Ebben a (publikus) repóban **nincsenek** valódi kérdéssorok, csak egy bemutató sor a tesztekhez (`tests/fixtures/demo-set.json`). Az éles kérdéssorokat ne töltsd fel ide.

## Beüzemelés (egyszer kell)

### 1. Supabase projekt
1. Regisztrálj a [supabase.com](https://supabase.com)-on, és hozz létre egy új projektet (**New project**). A régió legyen **Central EU (Frankfurt)**. Az adatbázis-jelszót mentsd el, de az apphoz nem lesz rá szükség.
2. A bal menüben nyisd meg a **SQL Editor**-t, illeszd be a [`supabase/schema.sql`](supabase/schema.sql) teljes tartalmát, majd **Run**.
3. Új lekérdezésben állítsd be a szervezői kulcsot. Legyen hosszú, legalább 16 karakteres, és csak te ismerd:
   ```sql
   insert into est.admin_keys (key_hash, label)
   values (est.sha('IDE-A-SAJAT-HOSSZU-KULCSOD'), 'Matyi');
   ```
4. **Project Settings → API Keys**: másold ki a **publishable** kulcsot (`sb_publishable_…`). A projekt URL-je (`https://xxxx.supabase.co`) a **Data API** oldalon, vagy a felső **Connect** gombnál található.

### 2. A weboldal beállítása
Írd be a két értéket a [`web/config.js`](web/config.js) fájlba, és commitold. A publishable kulcs nyilvános, nyugodtan lehet a repóban.

### 3. GitHub Pages
A repó **Settings → Pages** oldalán a *Build and deployment / Source* legyen **GitHub Actions**. Ezután minden `main`-re küldött változás után lefutnak a tesztek, és ha zöldek, kikerül az oldal ide: `https://<felhasználó>.github.io/estimathon/`.

### Jó tudni az ingyenes Supabase-ről
Ha egy hétig nincs forgalom, a Supabase szünetelteti a projektet. Ilyenkor a Supabase felületén egy kattintással (**Restore project**) újraindítható, de **a játék előtt egy nappal érdemes megnyitni az admin oldalt**, hogy ne a helyszínen derüljön ki. Egy játék forgalma (10 csapat, 30 perc) nagyságrendekkel a keret alatt marad.

## Egy játék lebonyolítása
1. `admin.html` → belépés a kulccsal → kérdéssor JSON betöltése (fájlból vagy beillesztve) → **Játék létrehozása**.
2. Nyisd meg a **Kivetítő** linket a projektoron: itt van a regisztrációs QR és a kód.
3. A csapatok beolvassák a QR-t, és megadják a csapatnevet. A csapatlap linkjét (QR) megoszthatják a csapattársaikkal.
4. **Játék indítása** az admin oldalon: elindul a 30 perces óra, a kivetítőn a ranglista és a kérdéslap QR-je jelenik meg.
5. Az idő lejártával a játék magától lezárul (vagy: **Játék befejezése most**). A kivetítőn **Megoldások felfedése** gombbal kérdésenként mutathatók a helyes értékek.

## Rejtett kérdésbank és véletlen kérdéssor
Az admin felületen a **Véletlen játék létrehozása** gomb a szerveren, véletlenszerűen húz 13 kérdést a `est.question_bank` táblából (a legkevesebbszer használtakat és lehetőleg különböző témákat részesíti előnyben), így a szervező sem látja előre a kérdéseket. A bankot csak SQL-lel lehet feltölteni, a tartalmát egyetlen nyilvános függvény sem adja vissza: `node scripts/bank-sql.mjs kerdessor.json [forras]` kiírja a futtatandó `select est.import_bank(...)` parancsot.

## Kérdéssor formátum
Ugyanaz, mint a generált kérdéssoroké; a fölösleges mezőket (`sources`, `notes`) az app figyelmen kívül hagyja:
```json
{
  "set_id": "set-01",
  "rules": { "time_limit_minutes": 30, "slips": 18 },
  "questions": [
    { "id": 1, "topic": "Építészet", "text": "Milyen magas …?", "unit": "m", "answer": 828 }
  ]
}
```
A `answer` csak pozitív szám lehet. Egy sorban 1–30 kérdés lehet, a klasszikus játék 13 kérdéses.

## Fejlesztés és tesztek
Kell hozzá Node 22 és PostgreSQL 14 vagy újabb (a tesztek ideiglenes adatbázist indítanak, és utána törlik).

```bash
npm ci
npm run test:unit   # számértelmezés, formázás, pontozás
npm run test:db     # a valódi schema.sql: jogosultságok, csatlakozás, beadás, 18 lap, idő, párhuzamosság, SQL = JS pontozás
npx playwright install chromium
npm run test:e2e    # teljes játék böngészőben: szervező, kivetítő, 10 csapat telefonon, kérdéslap
npm run serve       # helyi kipróbálás: http://127.0.0.1:8080/admin.html (a kulcsot kiírja)
```
A helyi szerver (`tests/support/server.mjs`) a Supabase REST API RPC-végpontját utánozza (`POST /rest/v1/rpc/<fn>`, `anon` szerepkörrel), így ugyanaz a frontend fut helyben és élesben is.
