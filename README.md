# Bookify

Bookify je projekt spletne aplikacije za rezervacijo terminov pri ponudnikih storitev, na primer frizerjih.

Stranka lahko pregleda storitve in proste termine ter ustvari ali odpove rezervacijo. Ponudnik upravlja svojo ponudbo in razpoložljivost.

## Trenutna implementacija

Implementirane so tri mikrostoritve v Node.js:

| Storitev | Ogrodje | Vrata |
| --- | --- | --- |
| User | Express | 3001 |
| Catalog | Fastify | 3002 |
| Notification | Koa | 3003 |

Vsaka ima svojo PostgreSQL bazo, Dockerfile, Swagger UI na `/docs` in OpenAPI dokumentacijo na `/openapi.json`. Provider, Availability, Booking in React frontend še niso implementirani.

Prijava vrne JWT z `sub`, `name`, `iat` in `exp`. Vse tri storitve preverjajo JWT; odjava in sprememba gesla razveljavita ustrezne seje.

## Lokalni zagon

```bash
cp .env.example .env
docker compose up --build
```

Za teste brez Dockerja potrebuješ Node.js 24 ali novejši:

```bash
npm ci
npm test
```

Podrobnosti so v [navodilih za razvoj in zagon](docs/razvoj.md).

## Dokumentacija

- [Načrt razvoja mikrostoritev – naloga 2](docs/nacrt-mikrostoritev.md)
- [Razvoj, zagon in povezovanje storitev](docs/razvoj.md)
- [Arhitektura in mikrostoritve](docs/arhitektura.md)
- [Predvideni API klici](docs/api.md)
- [Izvirna idejna zasnova (PDF)](docs/Bookify.pdf)
