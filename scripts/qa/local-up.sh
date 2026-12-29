#!/usr/bin/env bash
# Levanta una instancia LOCAL de la versión del árbol de trabajo, con datos temporales.
# Uso: scripts/qa/local-up.sh            → arranca en el puerto 3999 y escribe el seed en scripts/qa/.seed.json
#      scripts/qa/local-up.sh stop       → detiene la instancia
set -u
D=${QA_DATA_DIR:-/tmp/check-local-qa}
PORT=3999
if [ "${1:-}" = "stop" ]; then
  if [ -f "$D/server.pid" ]; then kill "$(cat "$D/server.pid")" 2>/dev/null; rm -f "$D/server.pid"; echo "instancia local detenida"; fi
  exit 0
fi
if [ -f "$D/server.pid" ] && kill -0 "$(cat "$D/server.pid")" 2>/dev/null; then echo "ya hay una instancia en el puerto $PORT (pid $(cat "$D/server.pid"))"; exit 0; fi
rm -rf "$D"; mkdir -p "$D"
export DATA_PATH="$D" NODE_ENV=production PORT=$PORT
export JWT_SECRET="$(openssl rand -hex 32)" ENCRYPTION_KEY="$(openssl rand -hex 32)"
export ADMIN_PASSWORD='Qa-Local-2026!x'
cd "$(dirname "$0")/../.." || exit 1
node "$(dirname "$0")/local-seed.js" 2>/dev/null | grep '^SEED>>' | sed 's/^SEED>>//' > "$D/seed.json"
[ -s "$D/seed.json" ] || { echo "la siembra falló"; exit 1; }
umask 077; cp "$D/seed.json" "$(dirname "$0")/.seed.json"
nohup node server.js > "$D/server.log" 2>&1 &
echo $! > "$D/server.pid"
for i in $(seq 1 40); do
  if curl -fsS "http://127.0.0.1:$PORT/api/health" >/dev/null 2>&1; then
    echo "instancia local arriba: http://127.0.0.1:$PORT  (versión $(curl -fsS http://127.0.0.1:$PORT/api/app-version | sed 's/.*"version":"\([^"]*\)".*/\1/'), pid $(cat "$D/server.pid"))"
    exit 0
  fi
  sleep 1
done
echo "la instancia no respondió en 40 s; cola del log:"; tail -15 "$D/server.log"; exit 1
