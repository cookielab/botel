# Botel for Blood apps

Botel is a local OpenTelemetry store. Your app sends its traces and logs to it, and you read them in the browser, in the terminal, on the command line, or let a coding agent read them.

## Install

You need the archive `botel-<version>-linux-<arch>.tar.gz` for your machine, from whoever gave you this guide:

| | |
|---|---|
| `arm64` | Armv8.2 with dot product, such as a Raspberry Pi 5 or AWS Graviton2 |
| `amd64` | x86-64-v3: Intel Haswell, AMD Zen or newer |

Both need glibc 2.34 or newer, as in Debian 12, Ubuntu 22.04 or RHEL 9. Alpine doesn't work, because it has another C library, and its package `gcompat` doesn't help.

In the directory with the archive, with its name in the first line:

```sh
name=botel-<version>-linux-<arch>
mkdir -p ~/.local/share ~/.local/bin
tar -xzf "$name.tar.gz" -C ~/.local/share
ln -sfn ~/.local/share/"$name"/botel ~/.local/bin/botel
export PATH="$HOME/.local/bin:$PATH"
botel start
```

`~/.local/bin` must be in your `PATH`, so put the `export` into the profile of your shell too if it isn't. Leave the files of the archive together: the program needs the directory `web` beside it.

`botel start` runs one server in the background for all your projects, and returns once it stores telemetry. The `url` in its output is `http://127.0.0.1:27686`. `botel status` says what runs, and `botel stop` stops it.

To update, install the new archive the same way and run `botel restart`. Then you can delete the old directory in `~/.local/share`. Your data is in `~/.local/state/botel` and stays.

## Send traces and logs

This is a whole app. It needs Blood 0.0.23, and Clang to build it. Put these three files into an empty directory.

For an app of your own:

1. Add the `deps` and `grants` to your `package.blood`. In a workspace, the `grants` go into `workspace.blood`.
2. Copy `telemetry.blood`, and change `shop` in its `namespace` to that of your app.
3. Copy the body of `main`, and put your code in place of the two calls of `take_order`.

`package.blood` allows the packages `otel` for traces and `log.otlp` for logs to use the network:

```blood
Package {
    name: "shop"
    entry: "shop.main"
    deps: [
        Dep { name: "http", source: .Blood, caps: [.Clock, .Fs, .Net, .Process, .Random, .Scheduler] }
        Dep { name: "log.otlp", source: .Blood, caps: [.Clock, .Env, .Fs, .Net, .Process, .Random, .Scheduler, .Stdio] }
        Dep { name: "otel", source: .Blood, caps: [.Clock, .Env, .Fs, .Net, .Process, .Random, .Scheduler] }
    ]
    grants: [
        Grant { via: ["log.otlp", "log"], caps: [.Clock, .Env, .Fs, .Stdio] }
        Grant { via: ["http", "schedule"], caps: [.Clock] }
        Grant { via: ["http", "tls"], caps: [.Fs] }
        Grant { via: ["http", "tls.io"], caps: [.Fs, .Net] }
    ]
}
```

`telemetry.blood` collects spans and logs, and sends them once a second:

```blood
/// Sends the spans and logs of this app to Botel.
namespace shop

/// The spans and logs that wait to be sent. What finds a queue full is dropped.
pub struct Telemetry {
    pub config: log.otlp.Config,
    pub logs: log.otlp.Queue,
    priv tracer: std.sync.Mutex<otel.Tracer>,
    priv spans: otel.SharedBatchProcessor,
}

pub fn Telemetry.new(service: str) -> Telemetry needs { std.sys.Env, std.sys.Random } fails { std.os.Errno } {
    let config = log.otlp.Config.from_env(service)
    // Another try could store the same logs twice.
    config.max_retries = 0
    if std.sys.Env.var("OTEL_EXPORTER_OTLP_ENDPOINT") is .None { config.endpoint = "http://127.0.0.1:27686" }
    let resource = otel.Resource.with_service_name(config.service_name)
    Telemetry {
        config,
        logs: log.otlp.Queue.new(),
        tracer: std.sync.Mutex.new(otel.Tracer.new(otel.TracerConfig { scope: otel.Scope.new(service) })?),
        spans: otel.SharedBatchProcessor.new(resource),
    }
}

pub fn Telemetry.close(move telemetry: Telemetry) {
    let Telemetry { logs, tracer, spans, .. } = move telemetry
    logs.close()
    let _ = std.sync.Mutex.into_inner(move tracer)
    spans.release()
}

/// Starts a span. Without a parent it starts a new trace.
pub fn Telemetry.start(telemetry: Telemetry, name: str, kind: otel.SpanKind, parent: otel.SpanContext = otel.SpanContext.invalid()) -> otel.Span needs { std.sys.Clock } {
    telemetry.tracer.with { mut tracer => tracer.start_now(name, kind, parent) }
}

/// Ends a span. One that never gets here is never sent.
pub fn Telemetry.end(telemetry: Telemetry, move span: otel.Span) needs { std.sys.Clock } {
    if span.finish_now() is .Some(done) { let _ = telemetry.spans.on_end(done) }
}

/// Logs with this context belong to the span.
pub fn log_context(span: otel.Span) -> Option<std.log.SpanContext> {
    let .Some(trace_id) = std.log.TraceId.from_u64s(span.context.trace_id.hi, span.context.trace_id.lo) else { return .None }
    let .Some(span_id) = std.log.SpanId.from_u64(span.context.span_id.raw) else { return .None }
    .Some(std.log.SpanContext { trace_id, span_id, flags: span.context.trace_flags.raw })
}

/// Sends what waits once a second until `stop` is set, and then the rest. Says on stderr that something got lost the first time,
/// and at the end how much.
pub fn Telemetry.send(telemetry: Telemetry, stop: std.sync.WaitFlag) needs { http.Client, std.sys.Clock, std.sys.Stdio } {
    let exporter = otel.OtlpHttpExporter.new(otel.OtlpHttpConfig { endpoint: log.otlp.traces_url(telemetry.config.endpoint), max_retries: 0, timeout_ms: 5000 })
    let (is_reported, problem) = (false, "a queue was full, or the server refused them")
    loop {
        let is_last = stop.wait_timeout(1_000_000_000)
        while telemetry.logs.len() > 0 { let _ = log.otlp.drain_once(telemetry.logs, telemetry.config) }
        if telemetry.logs.last_error() is .Some(error) { problem = error }
        if (try exporter.flush_shared_all(telemetry.spans)) is .Err(error) { problem = "$error" }
        let spans = telemetry.spans.stats()
        let lost = telemetry.logs.dropped() + telemetry.logs.failed() + spans.dropped + spans.rejected + if is_last { telemetry.spans.len() } else { 0 }
        if lost > 0 && (is_last || !is_reported) {
            std.sys.Stdio.eprintln("telemetry: lost $lost spans and logs so far, sending to ${telemetry.config.endpoint}: $problem")
            is_reported = true
        }
        if is_last { return }
    }
}
```

`main.blood` is the app:

```blood
namespace shop

@derive(Copy)
struct CardDeclined {}

fn charge_card(telemetry: Telemetry, order: otel.SpanContext, amount: i64) needs { std.sys.Clock, std.Log } fails { CardDeclined } {
    let span = telemetry.start("charge card", .Client, order)
    defer telemetry.end(move span)
    span.set_int("payment.amount", amount)
    if amount > 100 {
        span.set_status(.Error)
        std.Log.log(.Error, "shop", "card declined", [.Int("payment.amount", amount)], log_context(span))
        fail CardDeclined {}
    }
}

fn take_order(telemetry: Telemetry, id: i64, amount: i64) needs { std.sys.Clock, std.Log } {
    let span = telemetry.start("take order", .Server)
    defer telemetry.end(move span)
    span.set_int("order.id", id)
    std.Log.log(.Info, "shop", "order received", [.Int("order.id", id)], log_context(span))
    charge_card(telemetry, span.context, amount) catch { CardDeclined {} => span.set_str("order.outcome", "refused") }
}

pub fn main() fails { std.os.Errno } {
    // The packages that send must not log through themselves, so they get `Null` and only the app gets `Exporter`.
    provide { std.sys.Host, std.Log.Null, std.tasks.PoolTasks } {
        let telemetry = Telemetry.new("shop")?
        defer telemetry.close()
        let stop = std.sync.WaitFlag.new()
        defer std.sync.WaitFlag.close(move stop)
        scope {
            let sender = fork {
                // Only for sending, because it allows HTTP without TLS.
                provide { http.DnsLookup, http.ClientFetch(log.otlp.client_fetch_config(telemetry.config.endpoint)) } { telemetry.send(stop) }
            }
            defer {
                telemetry.logs.shutdown()
                stop.notify_all()
                let _ = std.tasks.Task.join(move sender)
            }
            provide { log.otlp.Exporter(telemetry.logs, telemetry.config.min_level) } {
                // Your app runs here.
                take_order(telemetry, 1, 20)
                take_order(telemetry, 2, 500)
            }
        }
    }
}
```

Fetch the packages, build the app and run it:

```sh
blood pkg lock
blood build -o ./shop
./shop
```

It prints nothing if all went well. `botel traces shop` now prints two traces, one of them with an error, and `botel logs shop` three logs.

Good to know:

- **Only spans that end are sent.** With `defer`, as above, a span ends on every way out of the function.
- **What a signal or a trap ends sends nothing more**, so the last second is lost. A server should call `std.sys.Signals.open([.Int, .Term])` before the `fork` and serve with `http.serve_on_signals`. Then Ctrl-C and SIGTERM lose nothing.
- **The handlers of a server** get `telemetry` as a `view` parameter of their layer: `layer Shop(telemetry: view Telemetry): http.App needs { std.sys.Clock, std.Log }`. Then `provide { Shop(telemetry) } { .. }` around the call that serves replaces the orders.
- Pass `span.context` as the parent of the spans inside it, and `log_context(span)` to logs, so that Botel shows them together. `std.Log.info("...")` works too, but such a log belongs to no trace.
- Put what you want to search for into attributes, such as `order.id`, and not into names. Whole numbers are `i64`, so a length needs `.to_i64()`.
- Botel also takes metrics at `/v1/metrics`, but Blood has no package that sends them over OTLP. `botel trace-stats operation p95_duration shop` computes durations from the traces instead.
- Log why something failed. Botel keeps the status of a span, but not the text that `set_status` also takes.
- `OTEL_EXPORTER_OTLP_ENDPOINT` changes the address and `OTEL_SERVICE_NAME` the name of the service. Write `127.0.0.1` and not `localhost`: `log.otlp` allows HTTP without TLS only for that address.
- **Without Botel the app works as before.** It says on stderr how much got lost. If Botel runs but doesn't answer, the app can end up to 17 s later.

## Look at them

**In the browser**, open <http://127.0.0.1:27686>. Choose the service `shop`, then a trace: it shows the spans as a waterfall, and the logs and attributes of each. **Logs** searches all logs.

**In the terminal**, run `botel`. `Enter` opens a trace and then a span, `Esc` goes back, `Tab` shows the logs, `[` and `]` change the service, `?` shows all keys and `q` quits.

**On the command line**, the answers are JSON:

```sh
botel services
botel traces shop
botel search-spans shop "charge card" attr.payment.amount=500
botel search-logs shop declined
botel trace-logs <trace-id>
```

`botel help` lists all commands.

**From a coding agent**, register the MCP server once:

```sh
claude mcp add --scope user botel -- botel mcp
codex mcp add botel -- botel mcp
```

For another agent, enter the command `botel` with the argument `mcp`. The agent then has tools such as `botel_search_traces` and `botel_get_trace_logs`. Ask it, for example: "Use Botel to find out why an order failed in shop." The directory `skills/botel-debug` in the archive is a skill that teaches it to debug this way. Copy it to where your agent looks for skills, such as `~/.claude/skills/`.

## If something is wrong

- **The service is missing.** Look at what the app prints on stderr, and compare the address there with the `url` of `botel status`. The commands look back 24 hours. Searches over MCP and HTTP look back one hour, unless they ask for more with `lookback`.
- **`botel start` says that the port is in use.** Set `BOTEL_OTEL_BASE_URL=http://127.0.0.1:27700` for `botel start`, `botel restart`, `botel span` and `botel` without a command, and `OTEL_EXPORTER_OTLP_ENDPOINT` to the same address for the app. The other commands and the MCP server find the one that runs. To move a server that already runs, use `botel restart`.
- **An answer names `SQLITE_TMPDIR`.** SQLite needs temporary files for large lists and for requests with tens of thousands of logs, and cannot write to `/var/tmp` or `/tmp`, as in some containers. Set it to a directory that it can write to, and run `botel restart`.
- **In a container**, the server ends with the container. Run `botel server`, which stays in the foreground, as its main process.

With `BOTEL_OTEL_ENABLED=1`, Botel also records its own requests and metrics, as the service `botel`.
