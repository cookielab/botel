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

This is a whole app. It needs Blood 0.0.29, and Clang to build it. Put these three files into an empty directory.

For an app of your own:

1. Add the `deps` and `grants` to your `package.blood`. In a workspace, the `grants` go into `workspace.blood`.
2. Copy `telemetry.blood`, and change `shop` in its `namespace` to that of your app.
3. Copy the body of `main`, and put your code in place of the two calls of `take_order`.

`package.blood` allows `otel.http` to send traces and logs over the network.

```blood
Package {
    name: "shop"
    entry: "shop.main"
    deps: [
        Dep { name: "http", source: .Blood, caps: [.Clock, .Fs, .Net, .Process, .Random, .Scheduler] }
        Dep { name: "otel.http", source: .Blood, caps: [.Clock, .Env, .Fs, .Net, .Process, .Random, .Scheduler, .Stdio] }
        Dep { name: "otel", source: .Blood, caps: [.Clock, .Env, .Random] }
        Dep { name: "tls", source: .Blood, caps: [.Fs] }
    ]
    grants: [
        Grant { source: .Blood, via: ["otel.http", "log"], caps: [.Clock, .Env, .Fs, .Stdio] }
        Grant { source: .Blood, via: ["http", "schedule"], caps: [.Clock] }
        Grant { source: .Blood, via: ["http", "tls.io"], caps: [.Fs, .Net] }
    ]
}
```

`telemetry.blood` collects spans and logs, and sends them once a second:

```blood
/// Sends the spans and logs of this app to Botel.
namespace shop

/// The spans and logs that wait to be sent. What finds a queue full is dropped.
pub struct Telemetry {
    pub config: otel.http.LogSink.Config,
    pub logs: otel.http.Queue,
    priv tracer: std.sync.Mutex<otel.Tracer>,
    priv spans: otel.SharedBatchProcessor,
}

pub fn Telemetry.new(service: str) -> Telemetry needs { std.sys.Env, std.sys.Random } fails { std.os.Errno, otel.Error, otel.http.Error } {
    let config = otel.http.LogSink.Config.from_env()?
    if (std.sys.Env.var("OTEL_SERVICE_NAME") ?? "").trim().is_empty() { config.resource = config.resource.merge(otel.Resource.with_service_name(service)) }
    if std.sys.Env.var("OTEL_EXPORTER_OTLP_ENDPOINT") is .None {
        if config.logs.endpoint is .Base { config.logs.endpoint = .Base("http://127.0.0.1:27686") }
        if config.traces.endpoint is .Base { config.traces.endpoint = .Base("http://127.0.0.1:27686") }
    }
    // Another try could store the same logs twice.
    config.logs.max_retries = 0
    config.traces.max_retries = 0
    config.logs.timeout = std.time.millis(2000)
    config.traces.timeout = std.time.millis(5000)
    let resource = config.resource.clone()
    let tracer = otel.Tracer.new(otel.TracerConfig { scope: otel.Scope.new(service) })?
    Telemetry {
        config,
        logs: otel.http.Queue.new()?,
        tracer: std.sync.Mutex.new(tracer),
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
pub fn Telemetry.start(telemetry: Telemetry, name: str, kind: otel.SpanKind, parent: Option<std.log.SpanContext> = .None) -> otel.Span needs { std.sys.Clock } {
    let context = parent.map({ move span => otel.TraceContext { span } })
    telemetry.tracer.with { mut tracer => tracer.start_now(name, kind, context) }
}

/// Ends a span. One that never gets here is never sent.
pub fn Telemetry.end(telemetry: Telemetry, move span: otel.Span) needs { std.sys.Clock } {
    if span.finish_now() is .Some(done) { let _ = telemetry.spans.on_end(done) }
}

/// Sends what waits once a second until `stop` is set, and then the rest. Says on stderr that something got lost the first time,
/// and at the end how much.
pub fn Telemetry.send(telemetry: Telemetry, stop: std.sync.WaitFlag) needs { http.Client, std.sys.Clock, std.sys.Stdio } {
    let exporter = otel.http.Exporter.new(telemetry.config.traces.clone())
    let (is_reported, problem) = (false, "a queue was full, or the server refused them")
    loop {
        let is_last = stop.wait_timeout(1_000_000_000)
        while telemetry.logs.len() > 0 {
            if (try otel.http.drain_once(telemetry.logs, telemetry.config)) is .Err(error) {
                std.sys.Stdio.eprintln("telemetry: $error")
                return
            }
        }
        if telemetry.logs.last_error() is .Some(error) { problem = error }
        try { let _ = exporter.flush_shared_all(telemetry.spans)? } catch { error => problem = "could not encode or send spans" }
        let spans = telemetry.spans.stats()
        let lost = telemetry.logs.dropped() + telemetry.logs.failed() + spans.dropped + spans.rejected + if is_last { telemetry.spans.len() } else { 0 }
        if lost > 0 && (is_last || !is_reported) {
            std.sys.Stdio.eprintln("telemetry: lost $lost spans and logs so far, sending to the collector: $problem")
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

fn charge_card(telemetry: Telemetry, order: std.log.SpanContext, amount: i64) needs { std.sys.Clock, std.Log } fails { CardDeclined } {
    let span = telemetry.start("charge card", .Client, .Some(order))
    defer telemetry.end(move span)
    span.set_int("payment.amount", amount)
    if amount > 100 {
        span.set_status(.Error("card declined"))
        std.Log.log(.Error, "shop", "card declined", [.Int("payment.amount", amount)], .Some(span.context.span))
        fail CardDeclined {}
    }
}

fn take_order(telemetry: Telemetry, id: i64, amount: i64) needs { std.sys.Clock, std.Log } {
    let span = telemetry.start("take order", .Server)
    defer telemetry.end(move span)
    span.set_int("order.id", id)
    std.Log.log(.Info, "shop", "order received", [.Int("order.id", id)], .Some(span.context.span))
    charge_card(telemetry, span.context.span, amount) catch { CardDeclined {} => span.set_str("order.outcome", "refused") }
}

pub fn main() fails { std.os.Errno, otel.Error, otel.http.Error } {
    // The packages that send must not log through themselves, so they get `Null` and only the app gets `LogSink`.
    provide { std.sys.Host, std.Log.Null, std.tasks.PoolTasks } {
        let telemetry = Telemetry.new("shop")?
        defer telemetry.close()
        let stop = std.sync.WaitFlag.new()
        defer std.sync.WaitFlag.close(move stop)
        scope {
            let sender = fork {
                // Only for sending, because it allows HTTP without TLS.
                provide { tls.Disabled, http.DnsLookup, http.ClientFetch(telemetry.config.client_fetch_config()) } { telemetry.send(stop) }
            }
            defer {
                telemetry.logs.shutdown()
                stop.notify_all()
                let _ = std.tasks.Task.join(move sender)
            }
            provide { otel.http.LogSink(telemetry.logs, telemetry.config.min_level) } {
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
- Pass `.Some(span.context.span)` as the parent of the spans inside it and to logs, so that Botel shows them together. `std.Log.info("...")` works too, but such a log belongs to no trace.
- Put what you want to search for into attributes, such as `order.id`, and not into names. Whole numbers are `i64`, so a length needs `.to_i64()`.
- Use `otel.http.Exporter.export_metrics` to send metrics to `/v1/metrics`. `botel trace-stats operation p95_duration shop` computes durations from the traces instead.
- Log why something failed. Botel keeps the status of a span, but not the text that `set_status` also takes.
- `OTEL_EXPORTER_OTLP_ENDPOINT` changes the address and `OTEL_SERVICE_NAME` the name of the service. Write `127.0.0.1` and not `localhost`: `otel.http` allows HTTP without TLS only for that address. For an `https://` address, put `tls.Unaudited` in place of `tls.Disabled`. It is the TLS of Blood, which nobody has audited.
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
- **In a container**, the server ends with the container. Run `botel server`, which stays in the foreground, as its main process.

With `BOTEL_OTEL_ENABLED=1`, Botel also records its own requests and metrics, as the service `botel`.
