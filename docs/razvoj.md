# Razvoj in zagon

Implementirane so storitve User (Express), Catalog (Fastify), Notification (Koa), Provider (Express), Availability (Fastify), Booking (Koa) in Logging (Express). Vsaka uporablja svojo PostgreSQL bazo. Loge pošiljajo v RabbitMQ; podrobnosti so v [beleženju](belezenje.md). Vse teče lokalno; oblačne storitve niso potrebne.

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
| Provider | `http://localhost:3004` | `http://localhost:3004/openapi.json` |
| Availability | `http://localhost:3005` | `http://localhost:3005/openapi.json` |
| Booking | `http://localhost:3006` | `http://localhost:3006/openapi.json` |
| Logging | `http://localhost:3007` | `http://localhost:3007/openapi.json` |
| RabbitMQ | `amqp://localhost:5672` | `http://localhost:15672` (upravljalni vmesnik) |

Vsaka ima tudi `/health`, ki preveri povezavo do svoje baze. Baze nimajo javnih vrat in hranijo podatke v ločenih Docker volumnih. SQL datoteke `services/*/init.sql` se izvedejo ob prvi inicializaciji prazne baze.

Če so vrata `3001` zasedena, v korenski `.env` nastavi `USER_HOST_PORT=3101` in ponovno zaženi Compose. User bo dosegljiv na `http://localhost:3101`; notranja vrata in povezava `http://user:3001` ostanejo enaki.

## Swagger UI

Vsaka storitev ima interaktivno dokumentacijo na `/docs`, npr. `http://localhost:3101/docs` za User pri spremenjenem zunanjem portu. Swagger UI uporablja lokalni `/openapi.json` in lokalno shranjene datoteke, brez CDN.

Odpri operacijo, klikni **Try it out**, izpolni podatke in klikni **Execute**. Po prijavi kopiraj vrednost `token` v **Authorize → bearerAuth** (brez predpone `Bearer`). Za notranje operacije uporabi **internalKey** z vrednostjo `INTERNAL_API_KEY` iz `.env`. Prijavo opravi v User storitvi, isti žeton pa lahko uporabiš v Swagger UI ostalih storitev.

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

Vse storitve uporabljajo isti `JWT_SECRET` iz okolja (najmanj 32 bajtov). Compose ga prebere iz korenskega `.env`. Če datoteka že obstaja, dodaj novo spremenljivko; naključno vrednost lahko ustvariš z `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`. Skrivnost ostane samo na backendu.

| Atribut | Vsebina |
| --- | --- |
| `sub` | UUID uporabnika. |
| `name` | Ime uporabnika ob prijavi. |
| `iat` | Čas izdaje v sekundah. |
| `exp` | Čas poteka v sekundah, 24 ur po izdaji. |
| `jti` | UUID seje, enak vrnjenemu `sessionId`. |
| `iss` | `bookify-user`. |
| `aud` | `bookify-services`. |

Podpis je `HS256`; drugi algoritmi niso dovoljeni. Vsaka storitev lokalno preveri podpis, obvezne atribute, izdajatelja, občinstvo in čas veljavnosti. User nato preveri še sejo v svoji bazi. Ostale storitve za preverjanje razveljavitve seje pokličejo User `/users/me` z istim JWT. Ob nedostopnosti User storitve vrnejo `503` in ne dovolijo zaščitene operacije.

Notranji ključ `INTERNAL_API_KEY` ostaja ločen od `JWT_SECRET`.

### Napake za odjemalca

Neveljaven, potekel ali razveljavljen žeton vrne `401`, na primer:

```json
{"error":"JWT has expired; log in again","code":"TOKEN_EXPIRED"}
```

Možne kode so `AUTH_REQUIRED`, `INVALID_TOKEN`, `TOKEN_EXPIRED` in `SESSION_REVOKED`. `403` pomeni, da uporabnik nima pravice do podatkov, ne da je žeton potekel.

React odjemalec še ni implementiran. Ko ga dodamo, naj skupni HTTP odjemalec dodaja JWT v zahtevke; ob `401` naj izbriše shranjeni žeton, prikaže toast z napako in uporabnika vrne na prijavo. Pri `403` in `503` naj prikaže toast ter ohrani prijavo.

Catalog javno omogoča branje storitev; spreminja jih lahko lastnik ponudnikovega profila. Uporabnik lahko spreminja svoj profil, svoja obvestila in nastavitve. Seznam vseh uporabnikov je dostopen samo notranjim storitvam.

Za notranje klice storitve uporabljajo glavo `x-internal-key` z vrednostjo `INTERNAL_API_KEY`. Ta ključ naj bo enak v vseh storitvah in se ne pošilja v frontend. Ustvarjanje obvestil je notranja operacija, namenjena Booking Service.

## Povezave med storitvami

Naslovi drugih storitev se nastavijo z `USER_SERVICE_URL`, `CATALOG_SERVICE_URL`, `NOTIFICATION_SERVICE_URL`, `PROVIDER_SERVICE_URL`, `AVAILABILITY_SERVICE_URL` in `BOOKING_SERVICE_URL`; Compose uporablja imena storitev v svojem omrežju. Notranji klici pošljejo `x-internal-key` in `x-correlation-id` ter imajo časovno omejitev 3 s. Neobstoječ povezan zapis vrne `404`, nedostopna storitev `503`.

| Klicatelj | Klic | Namen |
| --- | --- | --- |
| User | `GET /providers?userId={id}&limit=1` | Zavrne izbris uporabnika s profilom ponudnika (`409`). |
| Catalog | `GET /providers/{id}` | Preveri ponudnika in lastništvo storitve. |
| Notification | `GET /bookings/{id}` | Preveri pripadnost rezervacije; branje ne sproži obvestila. |
| Provider | `GET /users/me`, notranje `GET /users/{id}` | Preveri uporabnika pred ustvarjanjem profila. |
| Provider | `GET /services?providerId={id}&limit=1` | Zavrne izbris ponudnika, ki ima storitve v katalogu (`409`). |
| Availability | `GET /services/{id}`, `GET /providers/{id}` | Preveri storitev, njeno trajanje in lastništvo; konec termina = začetek + trajanje. |
| Booking | `GET /slots/{id}`, `POST /slots/{id}/reserve`, `POST /slots/{id}/release` | Prebere, atomarno rezervira in sprosti termin. |
| Booking | `GET /services/{id}` | Preveri storitev termina. |
| Booking | `POST /notifications` | Obvesti uporabnika ob potrditvi in odpovedi. |

### Potek rezervacije

1. `POST /bookings` preveri uporabnika, prost termin in storitev ter shrani rezervacijo v stanju `pending`.
2. Availability rezervira termin z enim `UPDATE ... WHERE status = 'free'`; sočasna rezervacija dobi `409` in rezervacija preide v `failed`.
3. Če povezava z Availability pade, Booking prebere termin: če je že rezerviran zanjo, je rezervacija `confirmed`, sicer ostane `pending` in jo lahko uporabnik ponovi s `PUT /bookings/{id}/status` (`confirmed`).
4. Uspešna rezervacija postane `confirmed`. Nato Booking pokliče Notification; izid se shrani v `notificationStatus` (`sent`, `failed` ali `disabled`). Nedostopnost obvestil ne razveljavi rezervacije, obvestilo se ponovi s `POST /bookings/{id}/notifications`.
5. Odpoved (`PUT /bookings/{id}/status` s `cancelled` ali `PATCH /bookings/{id}/cancel`) sprosti termin z ID-jem rezervacije in pošlje obvestilo. Ponovna odpoved je varna in ne pošlje novega obvestila. Izbrisati je mogoče samo odpovedano ali neuspelo rezervacijo.

Termin ima stanja `free`, `blocked` in `reserved`. Rezerviranega termina ni mogoče prestaviti, blokirati ali izbrisati; termini istega ponudnika se ne smejo prekrivati.

Drugim storitvam sta na voljo notranja `GET /users/{id}` in javni `GET /services/{id}`. Za preverjanje uporabniške seje pokličejo `GET /users/me` z uporabnikovim JWT v glavi `Authorization`. Seznami vračajo JSON polja; paginacija uporablja `limit` (privzeto 20, največ 100) in `offset`.

## Testi brez Dockerja

```bash
npm ci
npm test
```

Testi preverijo vse načrtovane operacije, prijavo, lastništvo, validacijo, nedostopnost povezanih storitev in veljavnost OpenAPI dokumentacije. Preverijo tudi atribute JWT, napačen podpis, nedovoljene algoritme, potek in razveljavitev sej. Uporabljajo `pg-mem` za začasne baze in kratke testne odgovore povezanih storitev. Celoten potek (vseh šest storitev, vse povezave, dvojna rezervacija, sprostitev termina, nedostopna storitev obvestil in ohranitev podatkov po ponovnem zagonu) je bil preverjen z lokalnim `docker compose up --build`.

## Struktura

- `services/*`: sedem aplikacij, Dockerfile in začetne SQL tabele.
- `shared`: skupna validacija, napake, avtentikacija, HTTP klici, beleženje (`logging.js`) in sestavljanje OpenAPI iz definicij poti.
- `compose.yaml`: sedem aplikacij, sedem ločenih baz in RabbitMQ.
- `tests`: avtomatski testi brez Dockerja.

Odvisnosti upravljamo iz korena projekta z npm workspaces in enim `package-lock.json`. Vsaka Docker slika namesti samo odvisnosti svoje storitve in skupnega paketa.
