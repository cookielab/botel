# Botel

A local OpenTelemetry store, rewritten from [Motel](https://github.com/kitlangton/motel) in [Blood](https://github.com/anomalyco/blood). So far its server stores traces sent as OTLP JSON and answers queries about them. The [plan](docs/plan.md) lists what comes next.

## Build and run

You need [Mise](https://mise.jdx.dev), Clang 16 or newer, and Linux (arm64 or x86-64-v3) or macOS 15 on arm64. Linux also needs LLD. Mise installs the rest.

```sh
mise trust
mise run build
build/botel server
```

Point an OpenTelemetry exporter for OTLP over HTTP with JSON at `http://127.0.0.1:27686/v1/traces`, then read the traces back:

```sh
curl http://127.0.0.1:27686/api/services
curl http://127.0.0.1:27686/api/traces
curl http://127.0.0.1:27686/api/traces/<trace-id>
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
| `BOTEL_OTEL_TRACE_LOOKBACK_MINUTES` | `1440`. How far back `/api/services` looks |
| `BOTEL_RUNTIME_DIR` | The state directory: `$XDG_STATE_HOME/botel`, or `~/.local/state/botel` |

The server creates the database and its directory. It refuses a database that another program made.
