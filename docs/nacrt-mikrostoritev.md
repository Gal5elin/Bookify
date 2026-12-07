# Načrt mikrostoritev – naloga 2

Bookify omogoča pregled ponudnikov, storitev in prostih terminov ter ustvarjanje in odpoved rezervacij.

## Tehnologije in lokalni zagon

- Backend: Node.js in JavaScript.
- Frontend: React; za preizkus mikrostoritev ni potreben.
- Tri backend ogrodja: Express, Fastify in Koa.
- Podatkovne baze: PostgreSQL, lokalno v Dockerju.
- Zagon vseh storitev in baz: `docker compose up --build`.
- Brez oblačnih storitev, sporočilnega posrednika ali Kubernetes.

Vsaka mikrostoritev bo imela svoj Dockerfile, svoj PostgreSQL vsebnik in svoj Docker volume za podatke. Storitve bodo komunicirale prek HTTP in JSON v omrežju Docker Compose. Naslovi drugih storitev in povezave do baz bodo nastavljeni z okoljskimi spremenljivkami.

API Gateway iz prvotne zasnove za to nalogo še ni potreben. Storitve bodo za lokalno testiranje dostopne neposredno na različnih vratih.

## Razdelitev storitev

| Storitev | Član | Ogrodje | Lokalna vrata | Lastna baza in podatki |
| --- | --- | --- | --- | --- |
| User Service | Gal | Express | 3001 | `users_db`: uporabniki, seje |
| Catalog Service | Gal | Fastify | 3002 | `catalog_db`: storitve |
| Notification Service | Gal | Koa | 3003 | `notifications_db`: obvestila, nastavitve obveščanja |
| Provider Service | Neo | Express | 3004 | `providers_db`: ponudniki, kontaktni podatki |
| Availability Service | Neo | Fastify | 3005 | `availability_db`: termini |
| Booking Service | Neo | Koa | 3006 | `bookings_db`: rezervacije |

Vsaka storitev dostopa samo do svoje baze. Povezave na podatke drugih storitev se hranijo kot ID-ji in preverjajo prek API-ja.

## Operacije

Vsaka storitev bo imela najmanj dve različni poti za GET, POST, PUT in DELETE.

### User Service

| Metoda | Pot | Namen |
| --- | --- | --- |
| GET | `/users` | Seznam uporabnikov. |
| GET | `/users/{id}` | Profil uporabnika. |
| POST | `/users/register` | Registracija. |
| POST | `/users/login` | Prijava in ustvarjanje seje. |
| PUT | `/users/{id}` | Posodobitev profila. |
| PUT | `/users/{id}/password` | Sprememba gesla. |
| DELETE | `/users/{id}` | Izbris uporabnika. |
| DELETE | `/users/{id}/sessions/{sessionId}` | Odjava oziroma izbris seje. |

### Catalog Service

| Metoda | Pot | Namen |
| --- | --- | --- |
| GET | `/services` | Seznam storitev, tudi s filtrom `providerId`. |
| GET | `/services/{id}` | Podrobnosti storitve. |
| POST | `/services` | Dodajanje storitve. |
| POST | `/services/{id}/copies` | Kopiranje ponudbe kot nove storitve. |
| PUT | `/services/{id}` | Posodobitev storitve. |
| PUT | `/services/{id}/price` | Nastavitev cene. |
| DELETE | `/services/{id}` | Izbris storitve. |
| DELETE | `/services/{id}/image` | Odstranitev povezave do slike. |

### Notification Service

| Metoda | Pot | Namen |
| --- | --- | --- |
| GET | `/notifications?userId={id}` | Obvestila uporabnika. |
| GET | `/notifications/{id}` | Posamezno obvestilo. |
| POST | `/notifications` | Ustvarjanje obvestila o rezervaciji. |
| POST | `/notification-settings` | Ustvarjanje nastavitev uporabnika. |
| PUT | `/notifications/{id}/read` | Nastavitev prebranosti. |
| PUT | `/notification-settings/{userId}` | Posodobitev nastavitev. |
| DELETE | `/notifications/{id}` | Izbris obvestila. |
| DELETE | `/notification-settings/{userId}` | Izbris nastavitev in uporaba privzetih. |

Obvestila se shranjujejo in prikazujejo v aplikaciji; pošiljanje e-pošte ali SMS ni del osnovne verzije. Prvotna pot `PATCH /notifications/{id}/read` ostane na voljo.

### Provider Service

| Metoda | Pot | Namen |
| --- | --- | --- |
| GET | `/providers` | Seznam ponudnikov, tudi s filtrom `userId`. |
| GET | `/providers/{id}` | Profil ponudnika. |
| POST | `/providers` | Ustvarjanje profila ponudnika. |
| POST | `/providers/{id}/contacts` | Dodajanje kontakta. |
| PUT | `/providers/{id}` | Posodobitev profila. |
| PUT | `/providers/{id}/contacts/{contactId}` | Posodobitev kontakta. |
| DELETE | `/providers/{id}` | Izbris ponudnika. |
| DELETE | `/providers/{id}/contacts/{contactId}` | Izbris kontakta. |

### Availability Service

| Metoda | Pot | Namen |
| --- | --- | --- |
| GET | `/slots?providerId={id}` | Seznam terminov ponudnika. |
| GET | `/slots/{id}` | Podrobnosti termina. |
| POST | `/slots` | Ustvarjanje termina. |
| POST | `/slots/{id}/reserve` | Rezervacija prostega termina. |
| PUT | `/slots/{id}` | Sprememba časa prostega termina. |
| PUT | `/slots/{id}/status` | Nastavitev prostega ali blokiranega termina. |
| DELETE | `/slots/{id}` | Izbris prostega termina. |
| DELETE | `/slots/{id}/reservation` | Sprostitev rezervacije termina. |

Prvotna pot `POST /slots/{id}/release` ostane na voljo za sprostitev termina. Rezerviranega termina ni dovoljeno prestavljati, blokirati ali izbrisati. Sprostitev preveri ID pripadajoče rezervacije.

### Booking Service

| Metoda | Pot | Namen |
| --- | --- | --- |
| GET | `/bookings?userId={id}` | Seznam rezervacij uporabnika. |
| GET | `/bookings/{id}` | Podrobnosti rezervacije. |
| POST | `/bookings` | Ustvarjanje rezervacije. |
| POST | `/bookings/{id}/notifications` | Pošiljanje ali ponovitev obvestila. |
| PUT | `/bookings/{id}/note` | Posodobitev opombe. |
| PUT | `/bookings/{id}/status` | Potrditev ali odpoved rezervacije. |
| DELETE | `/bookings/{id}` | Izbris odpovedane rezervacije. |
| DELETE | `/bookings/{id}/note` | Odstranitev opombe. |

Prvotna pot `PATCH /bookings/{id}/cancel` ostane na voljo. Odpoved mora sprostiti termin ne glede na uporabljeno pot. Aktivne rezervacije ni dovoljeno neposredno izbrisati.

## Povezave med storitvami

Vsaka storitev bo klicala tudi vsaj eno storitev drugega člana skupine.

| Klicatelj | Ciljna storitev drugega člana | Namen |
| --- | --- | --- |
| User (Gal) | Provider (Neo) | Pred izbrisom uporabnika preveri njegove profile ponudnika; če obstajajo, zavrne izbris. |
| Catalog (Gal) | Provider (Neo) | Pred dodajanjem ali menjavo ponudnika storitve preveri njegov obstoj. |
| Notification (Gal) | Booking (Neo) | Pred ustvarjanjem obvestila preveri rezervacijo in njenega uporabnika. |
| Provider (Neo) | User (Gal) | Pred ustvarjanjem profila preveri uporabnika. |
| Availability (Neo) | Catalog (Gal) | Pred ustvarjanjem termina preveri storitev, trajanje in pripadnost ponudniku. |
| Booking (Neo) | Notification (Gal) | Ob ustvarjanju ali odpovedi pošlje zahtevo za obvestilo. |

Booking dodatno preveri uporabnika v User Service, podatke storitve v Catalog Service ter rezervira ali sprosti termin v Availability Service. Preverjanje obvestila v Booking Service je samo branje in ne sproži novega obvestila.

### Potek rezervacije

1. Booking preveri uporabnika, storitev in izbrani termin.
2. Ustvari rezervacijo v stanju `pending` in zahteva rezervacijo termina z njenim ID-jem.
3. Availability z atomarno spremembo v bazi rezervira samo prost termin. Ob sočasni rezervaciji vrne `409`.
4. Booking ob uspehu označi rezervacijo kot potrjeno, ob zavrnitvi pa kot neuspešno. Ob prekinitvi povezave preveri stanje termina pred ponovitvijo ali sprostitvijo.
5. Booking pokliče Notification. Nedostopnost obvestil ne razveljavi rezervacije; shrani se stanje neuspelega obveščanja za ročno ponovitev.
6. Ob odpovedi Booking sprosti termin in označi rezervacijo kot odpovedano. Ponovitev sprostitve za isto rezervacijo je varna.

## Podatki in skupna pravila

- Osnovni podatki: uporabnik ima ime, e-pošto in zgoščeno geslo; ponudnik `userId`; storitev `providerId`, naziv, ceno in trajanje; termin `serviceId`, `providerId`, začetek, konec in stanje; rezervacija `userId`, `serviceId`, `slotId` in stanje; obvestilo `userId`, `bookingId`, besedilo in prebranost.
- Prijava vrne podpisan JWT z `sub`, `name`, `iat` in `exp`. Storitve si delijo `JWT_SECRET` in preverjajo podpis ter potek. V bazi se hrani zgoščena vrednost žetona in čas poteka seje; dodatni klic `GET /users/me` zagotavlja preverjanje odjave in razveljavitve sej.
- Vhodni podatki se preverijo: obvezna polja, veljavni ID-ji, pozitivno trajanje in cena, začetek termina pred koncem. Gesla in žetoni se ne vračajo v seznamih ali profilih.
- Odgovori uporabljajo `200`, `201`, `204`, `400`, `401`, `403`, `404`, `409` in `503` glede na rezultat; napake imajo obliko `{ "error": "Opis napake" }`.
- Seznami imajo omejitev števila rezultatov. Baze imajo indekse za pogosto iskane ID-je, e-pošta uporabnika pa je enolična.
- Vsaka storitev uporablja majhen skupen nabor povezav do svoje baze in parametrizirane SQL poizvedbe. HTTP klici imajo časovno omejitev.

## Docker in OpenAPI

- En `compose.yaml` za šest storitev in šest baz; baze niso izpostavljene na gostiteljska vrata.
- Vsaka storitev ima `Dockerfile`, `Dockerfile.dockerignore`, `package.json` in `.env.example`. Odvisnosti so zaklenjene v skupnem korenskem `package-lock.json`.
- Slike uporabljajo majhno osnovno sliko Node.js, `npm ci --omit=dev` in uporabnika brez skrbniških pravic.
- SQL tabele se ob prvem zagonu ustvarijo iz začetnih SQL datotek. Podatki ostanejo v ločenih Docker volumnih.
- Vsaka storitev izpostavi `GET /health` in svojo dokumentacijo na `GET /openapi.json`.
- OpenAPI opiše dejanske poti, zahtevana polja, avtentikacijo, odgovore in napake. Pri Galovih storitvah nastaja iz istih definicij poti in shem, ki jih uporablja implementacija.

## Preverjanje zaključka

1. Zagnati vse vsebnike z `docker compose up --build` in preveriti `/health` ter `/openapi.json` vsake storitve.
2. Preveriti najmanj dve GET, POST, PUT in DELETE poti v vsaki storitvi.
3. Ustvariti uporabnika, ponudnika, storitev in termin; nato rezervacijo in obvestilo.
4. Preveriti vseh šest povezav do storitev drugega člana.
5. Preveriti zavrnitev dvojne rezervacije in sprostitev termina ob odpovedi.
6. Preveriti napačne podatke, neobstoječe ID-je in začasno nedostopnost druge storitve.
7. Ponovno zagnati vsebnike in preveriti ohranitev podatkov.
