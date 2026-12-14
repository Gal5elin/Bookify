# Beleženje in sporočilni posrednik (naloga 3)

Vse mikrostoritve beležijo klice in jih kot sporočila pošiljajo lastni instanci RabbitMQ v Docker Compose. Storitev Logging sporočila ob klicu prenese v svojo bazo.

```text
User ┐
Catalog ┤                    exchange bookify.logs (topic)              queue
Notification ┤ ──publish──▶  routing key log.<storitev>.<nivo>  ──log.#──▶ bookify.logs.queue ──POST /logs──▶ Logging ─▶ logs_db
Provider ┤
Availability ┤
Booking ┘
```

## RabbitMQ

| Nastavitev | Vrednost |
| --- | --- |
| Slika | `rabbitmq:4-management-alpine` |
| AMQP | `amqp://bookify:bookify_local_password@localhost:5672` (v Compose omrežju `rabbitmq:5672`) |
| Upravljalni vmesnik | `http://localhost:15672` (uporabnik `bookify`, geslo `bookify_local_password`) |
| Exchange | `bookify.logs`, tip `topic`, trajen |
| Vrsta | `bookify.logs.queue`, trajna, vezana s ključem `log.#` |

Uporabnika in geslo nastaviš z `RABBITMQ_USER` in `RABBITMQ_PASSWORD` v korenski `.env`. Exchange, vrsto in vezavo ustvarita (idempotentno) tako pošiljatelj kot Logging, zato ročna nastavitev ni potrebna. Sporočila so trajna (`persistent`), routing key `log.bookify-booking.warn` omogoča kasnejše dodatne vrste, npr. samo za napake (`log.*.error`).

## Correlation ID

- Odjemalec lahko pošlje glavo `x-correlation-id` (do 100 znakov `A-Z a-z 0-9 . _ -`). Če je ni ali ni veljavna, storitev ustvari nov UUID. Omejitev znakov preprečuje ponarejanje vrstic v logih.
- Storitev ID vrne v glavi odgovora `x-correlation-id`.
- Ob klicu druge storitve (`remote` v `shared`) se ID samodejno doda v glavo, zato vsi logi enega zahtevka (npr. `POST /bookings` → User → Availability → Catalog → Notification → Booking) nosijo isti ID.
- ID je shranjen v `AsyncLocalStorage`, zato ga ni treba ročno podajati skozi kodo.

## Struktura loga

```text
<timestamp> <nivo> <URL> Correlation: <id> [<aplikacija>] - <sporočilo>
2026-12-14 20:45:19,749 INFO http://localhost:3006/bookings Correlation: demo-123 [bookify-booking] - Klic storitve POST /bookings
2026-12-14 20:45:19,808 INFO http://localhost:3006/bookings Correlation: demo-123 [bookify-booking] - Klic storitve GET http://availability:3005/slots/8477a48d-…
2026-12-14 20:45:19,816 INFO http://availability:3005/slots/8477a48d-… Correlation: demo-123 [bookify-availability] - Klic storitve GET /slots/:id
2026-12-14 20:45:20,086 INFO http://localhost:3006/bookings Correlation: demo-123 [bookify-booking] - Odgovor 201 za POST /bookings (338 ms)
2026-12-14 20:45:20,122 WARN http://localhost:3006/bookings Correlation: demo-conflict [bookify-booking] - Odgovor 409 za POST /bookings: Slot is not available
```

Vsaka storitev vrstico izpiše na svoj standardni izhod (`docker compose logs <storitev>`) in jo kot JSON pošlje v RabbitMQ:

```json
{"id":"…","timestamp":"2026-12-14T20:45:19.749Z","level":"INFO","url":"http://localhost:3006/bookings","correlationId":"demo-123","service":"bookify-booking","message":"Klic storitve POST /bookings"}
```

Kaj se beleži:

| Dogodek | Nivo |
| --- | --- |
| Prejet klic (`Klic storitve <metoda> <pot>`) | `INFO` |
| Uspešen odgovor s statusom in trajanjem | `INFO` |
| Odgovor `4xx` z razlogom | `WARN` |
| Odgovor `5xx` | `ERROR` |
| Klic druge storitve s ciljnim URL-jem | `INFO` |
| Druga storitev vrne napako / ni dosegljiva | `WARN` / `ERROR` |
| Booking: potrjena, zavrnjena ali odpovedana rezervacija, neuspelo obvestilo | `INFO` / `WARN` |

Gesla, JWT in telesa zahtevkov se ne beležijo. Klici `/health` se ne beležijo, da ne zasujejo vrste. Če RabbitMQ ni dosegljiv, storitev deluje naprej; do 1000 logov počaka v pomnilniku in se pošlje ob ponovni povezavi.

## Logging Service (vrata 3007)

Express storitev z lastno PostgreSQL bazo `logs_db`. Vsi klici zahtevajo glavo `x-internal-key` z vrednostjo `INTERNAL_API_KEY`; Swagger UI je na `http://localhost:3007/docs`.

| Klic | Opis |
| --- | --- |
| `POST /logs` | Poveže se na RabbitMQ, prenese vsa sporočila iz `bookify.logs.queue` in jih shrani v bazo. Vrne `{"imported": n, "rejected": m}`. Sporočila potrdi (`ack`) šele po uspešni transakciji; neveljavna sporočila zavrne. |
| `GET /logs/{datumOd}/{datumDo}` | Logi med datumoma, urejeni po času. Datum `YYYY-MM-DD` zajame cel dan; dovoljen je tudi ISO čas. Neobvezni filtri: `correlationId`, `service`, `level`, `limit` (privzeto 500, največ 1000), `offset`. Vsak zapis vsebuje tudi oblikovano vrstico `line`. |
| `DELETE /logs` | Izbriše vse shranjene loge. Vrne `{"deleted": n}`. |

Primer:

```bash
K='x-internal-key: bookify-local-development-key-change-me'
curl -X POST http://localhost:3006/bookings -H 'Content-Type: application/json' -H "Authorization: Bearer $TOKEN" \
  -H 'x-correlation-id: demo-123' -d '{"slotId":"<id termina>"}'
curl -X POST http://localhost:3007/logs -H "$K"
curl "http://localhost:3007/logs/2026-12-01/2026-12-31?correlationId=demo-123" -H "$K"
curl -X DELETE http://localhost:3007/logs -H "$K"
```

Ponoven uvoz istega sporočila ne ustvari dvojnika, ker ima vsak log svoj UUID (`ON CONFLICT DO NOTHING`).
