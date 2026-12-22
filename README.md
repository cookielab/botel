# Botel

A local OpenTelemetry store, rewritten from [Motel](https://github.com/kitlangton/motel) in [Blood](https://github.com/anomalyco/blood). So far it has a server that answers a health check. The [plan](docs/plan.md) lists what comes next.

## Build and run

You need [Mise](https://mise.jdx.dev), Clang 16 or newer, and Linux (arm64 or x86-64-v3) or macOS 15 on arm64. Linux also needs LLD. Mise installs the rest.

```sh
mise trust
mise run build
build/botel server
```

```sh
curl http://127.0.0.1:27686/api/health
```

The first build compiles SQLite, which takes about a minute. Stop the server with Ctrl-C.

`mise run ci` runs every check, the same way CI does.

## Settings

| Variable | Default |
|---|---|
| `BOTEL_OTEL_BASE_URL` | `http://127.0.0.1:27686` |
| `BOTEL_OTEL_HOST` | The host in the base URL. Must be an IPv4 address or `localhost` |
| `BOTEL_OTEL_PORT` | The port in the base URL |
| `BOTEL_OTEL_DB_PATH` | `telemetry.sqlite` in the state directory |
| `BOTEL_RUNTIME_DIR` | The state directory: `$XDG_STATE_HOME/botel`, or `~/.local/state/botel` |

The server reports the database path but doesn't create the database yet.
