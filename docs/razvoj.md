# Razvoj in zagon

Implementirane so storitve User (Express), Catalog (Fastify) in Notification (Koa). Vsaka uporablja svojo PostgreSQL bazo. Vse teče lokalno; oblačne storitve niso potrebne.

## Docker

Iz korena projekta:

```bash
cp .env.example .env
docker compose up --build
```

Compose uporablja korenski `.env`. Datoteke `.env.example` pri posameznih storitvah samo prikazujejo njihove nastavitve; ni jih treba kopirati za Compose zagon. Vzorčna gesla in notranji ključ so namenjeni lokalnemu razvoju. Če spreminjaš geslo, uporabi znake, varne za povezovalni URL baze.

| Storitev | Naslov | Dokumentacija |
| --- | --- | --- |
| User | `http://localhost:3001` | `http://localhost:3001/openapi.json` |
| Catalog | `http://localhost:3002` | `http://localhost:3002/openapi.json` |
| Notification | `http://localhost:3003` | `http://localhost:3003/openapi.json` |

Vsaka ima tudi `/health`, ki preveri povezavo do svoje baze. Baze nimajo javnih vrat in hranijo podatke v ločenih Docker volumnih. SQL datoteke `services/*/init.sql` se izvedejo ob prvi inicializaciji prazne baze.

Če so vrata `3001` zasedena, v korenski `.env` nastavi `USER_HOST_PORT=3101` in ponovno zaženi Compose. User bo dosegljiv na `http://localhost:3101`; notranja vrata in povezava `http://user:3001` ostanejo enaki.

## Swagger UI

Vsaka storitev ima interaktivno dokumentacijo na `/docs`, npr. `http://localhost:3101/docs` za User pri spremenjenem zunanjem portu. Swagger UI uporablja lokalni `/openapi.json` in lokalno shranjene datoteke, brez CDN.

Odpri operacijo, klikni **Try it out**, izpolni podatke in klikni **Execute**. Po prijavi kopiraj vrednost `token` v **Authorize → bearerAuth** (brez predpone `Bearer`). Za notranje operacije uporabi **internalKey** z vrednostjo `INTERNAL_API_KEY` iz `.env`. Prijavo opravi v User storitvi, isti žeton pa lahko uporabiš v Swagger UI drugih dveh storitev.

Ustavitev brez brisanja podatkov:

```bash
docker compose down
```

## Prijava in dostop

Registracija:

```bash
curl -X POST http://localhost:3001/users/register \
  -H 'Content-Type: application/json' \
  -d '{"name":"Gal","email":"gal@example.com","password":"geslo12345"}'
```

Prijava:

```bash
curl -X POST http://localhost:3001/users/login \
  -H 'Content-Type: application/json' \
  -d '{"email":"gal@example.com","password":"geslo12345"}'
```

Prijava vrne `token` (JWT), `sessionId` in `user`. Pri zaščitenih uporabniških klicih pošlji glavo `Authorization: Bearer <token>`. JWT velja 24 ur; sprememba gesla razveljavi vse seje. Odjava je `DELETE /users/{id}/sessions/{sessionId}`. Po prehodu s starih žetonov sej na JWT se ponovno prijavi.

### JWT

Vse tri storitve uporabljajo isti `JWT_SECRET` iz okolja (najmanj 32 bajtov). Compose ga prebere iz korenskega `.env`. Če datoteka že obstaja, dodaj novo spremenljivko; naključno vrednost lahko ustvariš z `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`. Skrivnost ostane samo na backendu.

| Atribut | Vsebina |
| --- | --- |
| `sub` | UUID uporabnika. |
| `name` | Ime uporabnika ob prijavi. |
| `iat` | Čas izdaje v sekundah. |
| `exp` | Čas poteka v sekundah, 24 ur po izdaji. |
| `jti` | UUID seje, enak vrnjenemu `sessionId`. |
| `iss` | `bookify-user`. |
| `aud` | `bookify-services`. |

Podpis je `HS256`; drugi algoritmi niso dovoljeni. Vsaka storitev lokalno preveri podpis, obvezne atribute, izdajatelja, občinstvo in čas veljavnosti. User nato preveri še sejo v svoji bazi. Catalog in Notification za preverjanje razveljavitve seje pokličeta User `/users/me` z istim JWT. Ob nedostopnosti User storitve vrneta `503` in ne dovolita zaščitene operacije.

Nove Neove storitve naj uporabijo enak dogovor in preverjanje seje prek `/users/me`, da bo odjava veljala tudi pri njih. Notranji ključ `INTERNAL_API_KEY` ostaja ločen od `JWT_SECRET`.

### Napake za odjemalca

Neveljaven, potekel ali razveljavljen žeton vrne `401`, na primer:

```json
{"error":"JWT has expired; log in again","code":"TOKEN_EXPIRED"}
```

Možne kode so `AUTH_REQUIRED`, `INVALID_TOKEN`, `TOKEN_EXPIRED` in `SESSION_REVOKED`. `403` pomeni, da uporabnik nima pravice do podatkov, ne da je žeton potekel.

React odjemalec še ni implementiran. Ko ga dodamo, naj skupni HTTP odjemalec dodaja JWT v zahtevke; ob `401` naj izbriše shranjeni žeton, prikaže toast z napako in uporabnika vrne na prijavo. Pri `403` in `503` naj prikaže toast ter ohrani prijavo.

Catalog javno omogoča branje storitev; spreminja jih lahko lastnik ponudnikovega profila. Uporabnik lahko spreminja svoj profil, svoja obvestila in nastavitve. Seznam vseh uporabnikov je dostopen samo notranjim storitvam.

Za notranje klice storitve uporabljajo glavo `x-internal-key` z vrednostjo `INTERNAL_API_KEY`. Ta ključ naj bo enak v vseh storitvah in se ne pošilja v frontend. Ustvarjanje obvestil je notranja operacija, namenjena Booking Service.

## Povezave do Neovih storitev

Provider, Availability in Booking še niso dodani. Noben nadomestni strežnik se ne zažene. Operacije, ki potrebujejo manjkajočo storitev, vrnejo `503`; registracija, prijava in druge neodvisne operacije delujejo samostojno.

Pri dodajanju storitev v Compose uporabi imeni `provider` in `booking` oziroma spremeni `PROVIDER_SERVICE_URL` in `BOOKING_SERVICE_URL` v korenskem `.env`.

Dogovorjeni odgovori za povezovanje:

| Klic | Pričakovan JSON odgovor | Uporaba |
| --- | --- | --- |
| `GET /providers?userId={id}&limit=1` | Polje profilov, npr. `[]` ali `[{"id":"UUID"}]`; filter `userId` je obvezen za pravilno preverjanje. | User zavrne izbris, če ima uporabnik ponudnikov profil. |
| `GET /providers/{id}` | Objekt z `id` in `userId` (oba UUID). | Catalog preveri ponudnika in lastništvo. |
| `GET /bookings/{id}` | Objekt z `id` in `userId` (oba UUID). | Notification preveri pripadnost rezervacije. |

Vsi trije klici pošljejo notranji ključ. Neobstoječ zapis vrne `404`. Branje rezervacije ne sme sprožiti novega obvestila.

Drugim storitvam sta na voljo notranja `GET /users/{id}` in javni `GET /services/{id}`. Za preverjanje uporabniške seje pokličejo `GET /users/me` z uporabnikovim JWT v glavi `Authorization`. Seznami vračajo JSON polja; paginacija uporablja `limit` (privzeto 20, največ 100) in `offset`.

## Testi brez Dockerja

```bash
npm ci
npm test
```

Testi preverijo vse načrtovane operacije, prijavo, lastništvo, validacijo, nedostopnost povezanih storitev in veljavnost OpenAPI dokumentacije. Preverijo tudi atribute JWT, napačen podpis, nedovoljene algoritme, potek in razveljavitev sej v vseh treh storitvah. Uporabljajo `pg-mem` za začasne baze in kratke testne odgovore povezanih storitev. Dejanski PostgreSQL, Docker slike in skupno delovanje z Neovimi storitvami je treba dodatno preveriti ob lokalnem Docker zagonu.

## Struktura

- `services/user`, `services/catalog`, `services/notification`: aplikacije, Dockerfile in začetne SQL tabele.
- `shared`: skupna validacija, napake, avtentikacija, HTTP klici in sestavljanje OpenAPI iz definicij poti.
- `compose.yaml`: tri aplikacije in tri ločene baze.
- `tests`: avtomatski testi brez Dockerja.

Odvisnosti upravljamo iz korena projekta z npm workspaces in enim `package-lock.json`. Vsaka Docker slika namesti samo odvisnosti svoje storitve in skupnega paketa.
