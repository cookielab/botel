#!/usr/bin/env bash
# Uses the container image as somebody does who has only Docker: tests/image.sh <image>
set -euo pipefail

name="botel-test-$$"
trap 'docker rm -f "$name" >/dev/null 2>&1 || true; docker volume rm -f "$name" >/dev/null 2>&1 || true' EXIT
fail() { echo "FAILED: $*" >&2; docker logs "$name" >&2 || true; exit 1; }
has() { [[ "$1" == *"$2"* ]] || fail "no $2 in: ${1:0:2000}"; }
start() {
  docker run -d --name "$name" -p 127.0.0.1::27686 -v "$name":/data -e BOTEL_TRUSTED_HOSTS=botel "$1" >/dev/null
  url="http://$(docker port "$name" 27686/tcp)"
  curl -fsS -o /dev/null --retry 20 --retry-delay 1 --retry-all-errors "$url/api/health" || fail "it doesn't answer"
}

start "$1"
echo "$(docker exec "$name" botel --version), $(docker exec "$name" uname -m)"
[ "$(docker exec "$name" id -u)" = 1000 ] || fail "it runs as another user"
has "$(curl -fsS "$url/")" '<script type="module"'
has "$(curl -fsS -H 'Host: botel:27686' "$url/api/services")" '"data":[]'

curl -fsS -o /dev/null -H 'content-type: application/json' --data-binary @- "$url/v1/logs" <<END
{"resourceLogs":[{"resource":{"attributes":[{"key":"service.name","value":{"stringValue":"shop"}}]},"scopeLogs":[{"logRecords":[{"timeUnixNano":"$(date +%s)000000000","body":{"stringValue":"card declined"}}]}]}]}
END
has "$(docker exec "$name" botel search-logs shop declined)" '"body": "card declined"'
has "$(docker exec -i "$name" botel mcp <<'END'
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"test","version":"1"}}}
{"jsonrpc":"2.0","method":"notifications/initialized"}
{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"botel_services","arguments":{}}}
END
)" '"structuredContent":{"data":["shop"]}'

docker stop "$name" >/dev/null
[ "$(docker inspect -f '{{.State.ExitCode}}' "$name")" = 0 ] || fail "the stop"
docker rm "$name" >/dev/null
start "$1"
has "$(curl -fsS "$url/api/services")" shop
echo "passed"
