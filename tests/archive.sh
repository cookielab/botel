#!/usr/bin/env bash
# Uses an archive as somebody does who has nothing else: tests/archive.sh <archive>
# Only for a new Debian or Ubuntu container, because it adds a user and closes the directories for temporary files.
set -euo pipefail
if [ ! -e /.dockerenv ]; then echo "This is no container" >&2; exit 1; fi

if [ "$(id -u)" = 0 ]; then
  apt-get update -qq
  apt-get install -y -qq --no-install-recommends curl >/dev/null
  useradd --create-home tester
  cp "$1" /home/tester/botel.tar.gz
  cp "$0" /home/tester/test.sh
  chmod 755 /tmp /var/tmp /home/tester/test.sh
  cd /
  exec setpriv --reuid tester --regid tester --init-groups env -i HOME=/home/tester PATH=/usr/bin:/bin TERM=xterm-256color /home/tester/test.sh
fi

fail() { echo "FAILED: $*" >&2; exit 1; }
has() { [[ "$1" == *"$2"* ]] || fail "no $2 in: ${1:0:2000}"; }
url=http://127.0.0.1:27686

. /etc/os-release
echo "$PRETTY_NAME, $(uname -m), $(ldd --version | head -1)"
for tool in clang gcc cc node mise blood; do
  if command -v "$tool"; then fail "$tool is here"; fi
done

began="$(date +%s%N)"
tar -xzf ~/botel.tar.gz -C ~
mkdir ~/bin
ln -s ~/botel-*/botel ~/bin/botel
PATH="$HOME/bin:$PATH"
has "$(botel start)" '"running": true'
page="$(curl -fsS "$url/")"
echo "from unpacking to the first page: $((($(date +%s%N) - began) / 1000000)) ms"

echo "- web app"
has "$page" '<script type="module"'
assets="$(grep -oE '/assets/[^"]+' <<<"$page")"
styles="$(curl -fsS "$url$(grep -E '\.css$' <<<"$assets")")"
assets+=$'\n'"$(grep -oE '/assets/[^)"]+\.woff2?' <<<"$styles")"
[ "$(wc -l <<<"$assets")" -gt 10 ] || fail "too few assets: $assets"
for path in $assets /traces /openapi.json /api/docs/debug /api/docs/effect /api/docs/blood /api/docs/sentry; do
  curl -fsS -o /dev/null "$url$path" || fail "$path"
done

echo "- telemetry"
now="$(date +%s)"
resource='"resource":{"attributes":[{"key":"service.name","value":{"stringValue":"shop"}}]}'
trace=0123456789abcdef0123456789abcdef
send() { curl -fsS -o /dev/null -H 'content-type: application/json' --data-binary @- "$url/v1/$1"; }
send traces <<<"{\"resourceSpans\":[{$resource,\"scopeSpans\":[{\"spans\":[{\"traceId\":\"$trace\",\"spanId\":\"0123456789abcdef\",\"name\":\"checkout\",\"startTimeUnixNano\":\"$((now - 1))000000000\",\"endTimeUnixNano\":\"${now}000000000\"}]}]}]}"
send logs <<<"{\"resourceLogs\":[{$resource,\"scopeLogs\":[{\"logRecords\":[{\"traceId\":\"$trace\",\"timeUnixNano\":\"${now}000000000\",\"body\":{\"stringValue\":\"card declined\"}}]}]}]}"

echo "- command line"
has "$(botel traces shop)" '"rootOperationName": "checkout"'
has "$(botel search-logs shop declined)" '"body": "card declined"'

echo "- MCP"
answers="$(botel mcp <<'END'
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"test","version":"1"}}}
{"jsonrpc":"2.0","method":"notifications/initialized"}
{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"botel_services","arguments":{}}}
END
)"
has "$answers" '"structuredContent":{"data":["shop"]}'

echo "- terminal"
# Quits once the trace is on the screen, or after 20 s, which fails.
{ for _ in {1..100}; do if grep -q checkout ~/screen 2>/dev/null; then break; fi; sleep 0.2; done; printf q; } |
  timeout 30 script -qfec 'stty cols 100 rows 20; botel; echo "ended with $?"' /dev/null >~/screen || fail "the interface: $(cat -v ~/screen)"
has "$(cat ~/screen)" checkout
has "$(cat ~/screen)" 'ended with 0'

echo "- without a directory for temporary files"
key="$(printf 'k%.0s' {1..200})"
# In parts, because a much larger request needs such a file too.
for part in 1 2 3 4; do
  awk -v key="$key$part" -v now="$now" -v resource="$resource" -v trace="$trace" 'BEGIN {
    printf "{\"resourceSpans\":[{%s,\"scopeSpans\":[{\"spans\":[", resource
    for (i = 0; i < 5000; i++) printf "%s{\"traceId\":\"%s\",\"spanId\":\"%s-%d\",\"name\":\"many\",\"startTimeUnixNano\":\"%d000000000\",\"endTimeUnixNano\":\"%d000000000\",\"attributes\":[{\"key\":\"%s-%d\",\"value\":{\"intValue\":1}}]}", i ? "," : "", trace, substr(key, 200), i, now, now, key, i
    printf "]}]}]}"
  }' | send traces
done
keys="$url/api/facets?type=traces&field=attribute_keys"
has "$(curl -sS "$keys")" SQLITE_TMPDIR
SQLITE_TMPDIR="$HOME" botel restart </dev/null >/dev/null
has "$(curl -fsS "$keys")" "$key"

echo "- stop"
has "$(botel stop)" '"running": false'
if curl -s -o /dev/null "$url/"; then fail "it still answers"; fi
echo "passed"
