# Arhitektura

Bookify je zasnovan kot spletna aplikacija z mikrostoritvami:

```text
Frontend → API Gateway → Mikrostoritve
```

## Mikrostoritve

| Mikrostoritev | Odgovornost | Zadolžen |
| --- | --- | --- |
| User Service | Registracija, prijava in uporabniški profili. | Gal |
| Catalog Service | Upravljanje storitev, cen in trajanja. | Gal |
| Notification Service | Ustvarjanje in pregled obvestil o rezervacijah. | Gal |
| Provider Service | Upravljanje profilov ponudnikov. | Neo |
| Availability Service | Upravljanje in rezerviranje prostih terminov. | Neo |
| Booking Service | Ustvarjanje, pregled in odpoved rezervacij. | Neo |

## Povezave

- Booking Service prek REST API-ja preveri in rezervira termin v Availability Service.
- Ob nastanku ali odpovedi rezervacije Notification Service prejme dogodek in ustvari obvestilo.
- Catalog Service povezuje storitve s ponudniki prek ID-ja ponudnika.

Za osnovno verzijo bodo obvestila posredovana z neposrednim HTTP klicem. Lokalni Docker zagon, ogrodja, baze in povezave so določeni v [načrtu za nalogo 2](nacrt-mikrostoritev.md).

Glej tudi [predvidene API klice](api.md) in [izvirno idejno zasnovo](Bookify.pdf).
