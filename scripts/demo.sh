#!/usr/bin/env bash
# Predstavitev naloge 3: beleženje, correlation ID in RabbitMQ.
# Zagon iz korena projekta: bash scripts/demo.sh   (DEMO_AUTO=1 preskoči čakanje na Enter)
set -euo pipefail
cd "$(dirname "$0")/.."

for tool in docker curl jq; do command -v "$tool" >/dev/null || { echo "Manjka program: $tool"; exit 1; }; done
[ -f .env ] || cp .env.example .env
set -a; . ./.env; set +a

J='content-type: application/json'
K="x-internal-key: ${INTERNAL_API_KEY}"
USER_PORT=${USER_HOST_PORT:-3001}
TODAY=$(date -u +%F)
bold=$'\e[1m'; cyan=$'\e[36m'; green=$'\e[32m'; yellow=$'\e[33m'; reset=$'\e[0m'

pause() { [ "${DEMO_AUTO:-}" = 1 ] || read -rp $'\n'"${yellow}▶ Enter za naslednji korak${reset}"; }
step() { printf '\n%s━━━ %s ━━━%s\n' "$bold$cyan" "$1" "$reset"; }
say() { printf '%s💬 %s%s\n' "$green" "$1" "$reset"; }
show() { printf '%s$ %s%s\n' "$bold" "$1" "$reset"; }

step "Priprava: zaganjam Docker Compose (lahko traja minuto)"
docker compose up --build -d --wait >/dev/null 2>&1 || { docker compose ps; echo "Zagon ni uspel."; exit 1; }
echo "Vse storitve tečejo."

# Testni podatki: uporabnik, ponudnik, storitev in prost termin.
EMAIL="demo$(date +%s)@example.com"
USER_ID=$(curl -sf -XPOST "localhost:$USER_PORT/users/register" -H "$J" -d '{"name":"Gal","email":"'"$EMAIL"'","password":"geslo12345"}' | jq -r .id)
TOKEN=$(curl -sf -XPOST "localhost:$USER_PORT/users/login" -H "$J" -d '{"email":"'"$EMAIL"'","password":"geslo12345"}' | jq -r .token)
A="authorization: Bearer $TOKEN"
PROVIDER=$(curl -sf -XPOST localhost:3004/providers -H "$J" -H "$A" -d '{"userId":"'"$USER_ID"'","name":"Frizer Demo"}' | jq -r .id)
SERVICE=$(curl -sf -XPOST localhost:3002/services -H "$J" -H "$A" -d '{"providerId":"'"$PROVIDER"'","name":"Striženje","price":20,"duration":30}' | jq -r .id)
STARTS=$(date -u -d "+$((RANDOM % 300 + 30)) days" +%Y-%m-%dT10:00:00Z)
SLOT=$(curl -sf -XPOST localhost:3005/slots -H "$J" -H "$A" -d '{"serviceId":"'"$SERVICE"'","startsAt":"'"$STARTS"'"}' | jq -r .id)
# Začnemo s prazno vrsto in prazno bazo logov.
curl -sf -XPOST localhost:3007/logs -H "$K" >/dev/null
curl -sf -XDELETE localhost:3007/logs -H "$K" >/dev/null
echo "Pripravljen prost termin $SLOT. Vrsta in baza logov sta prazni."
cat <<EOF

${bold}V brskalniku odpri:${reset}
  http://localhost:15672   (uporabnik ${RABBITMQ_USER:-bookify}, geslo ${RABBITMQ_PASSWORD:-bookify_local_password})
EOF
pause

step "1. RabbitMQ: exchange in vrsta"
say "Vse mikrostoritve pošiljajo loge v naš RabbitMQ iz Docker Compose."
say "Exchange bookify.logs (topic) je s ključem log.# vezan na vrsto bookify.logs.queue."
echo "V brskalniku: zavihek Exchanges → klikni bookify.logs → razdelek Bindings."
pause

step "2. Rezervacija s correlation ID demo-123"
say "Booking pokliče User, Availability, Catalog in Notification; vsi dobijo isti ID."
show "curl -i -X POST localhost:3006/bookings -H 'x-correlation-id: demo-123' -d '{\"slotId\":\"$SLOT\"}'"
HEADERS=$(mktemp)
BODY=$(curl -s -D "$HEADERS" -XPOST localhost:3006/bookings -H "$J" -H "$A" -H 'x-correlation-id: demo-123' -d '{"slotId":"'"$SLOT"'"}')
grep -iE '^(HTTP|x-correlation-id)' "$HEADERS"; rm -f "$HEADERS"
echo "$BODY" | jq '{id, status, notificationStatus}'
say "ID se vrne v glavi odgovora."
pause

step "3. Vsaka storitev ima svoj log (standardni izhod)"
show "docker compose logs booking availability --tail 4"
docker compose logs booking availability --no-log-prefix --tail 4
pause

step "4. Napaka: isti termin še enkrat → WARN"
show "curl -X POST localhost:3006/bookings -H 'x-correlation-id: demo-conflict' ..."
curl -s -XPOST localhost:3006/bookings -H "$J" -H "$A" -H 'x-correlation-id: demo-conflict' -d '{"slotId":"'"$SLOT"'"}'; echo
sleep 1
COUNT=$(docker compose exec -T rabbitmq rabbitmqctl list_queues -q name messages | awk '$1 == "bookify.logs.queue" { print $2 }')
say "V vrsti zdaj čaka $COUNT sporočil."
echo "V brskalniku: zavihek Queues and Streams → bookify.logs.queue (stolpec Ready)."
pause

step "5. POST /logs: prenos iz vrste v bazo"
show "curl -X POST localhost:3007/logs -H 'x-internal-key: ...'"
curl -s -XPOST localhost:3007/logs -H "$K" | jq .
say "Sporočila se potrdijo (ack) šele po shranjevanju v bazo. Vrsta je zdaj prazna (osveži Queues)."
pause

step "6. GET /logs/{datumOd}/{datumDo}: sledenje enemu zahtevku"
show "curl 'localhost:3007/logs/$TODAY/$TODAY?correlationId=demo-123'"
curl -s "localhost:3007/logs/$TODAY/$TODAY?correlationId=demo-123" -H "$K" | jq -r '.[].line'
say "Format: <čas> <nivo> <URL> Correlation: <id> [<aplikacija>] - <sporočilo>"
say "En zahtevek gre skozi Booking → User → Availability → Catalog → Notification → Booking."
pause

step "7. Filtriranje: samo opozorila"
show "curl 'localhost:3007/logs/$TODAY/$TODAY?level=WARN'"
curl -s "localhost:3007/logs/$TODAY/$TODAY?level=WARN" -H "$K" | jq -r '.[].line'
echo
show "curl 'localhost:3007/logs/$TODAY/$TODAY' | jq length   # vsi logi današnjega dne"
curl -s "localhost:3007/logs/$TODAY/$TODAY" -H "$K" | jq length
pause

step "8. DELETE /logs"
show "curl -X DELETE localhost:3007/logs -H 'x-internal-key: ...'"
curl -s -XDELETE localhost:3007/logs -H "$K" | jq .
curl -s "localhost:3007/logs/$TODAY/$TODAY" -H "$K" | jq length
say "Baza logov je prazna."

step "Konec"
echo "Swagger Logging storitve: http://localhost:3007/docs  ·  ustavitev: docker compose down"
