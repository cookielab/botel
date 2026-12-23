# Effect notes

Use these only if the target repo already uses Effect or `@effect/*`.

## Runtime

- Look at the existing runtime and its observability setup before you add anything.
- If the repo already exports OTLP, change only the URLs.
- Otherwise use the exporters in `effect` itself, `effect/observability` in Effect 4.2, before you add OpenTelemetry packages.
- Provide telemetry once, in the main runtime, not for each feature or request.

Export traces and logs separately. Botel doesn't store metrics yet, so `Otlp.layer`, which also sends metrics, logs a warning about a 404.

```ts
import { Layer } from "effect"
import { FetchHttpClient } from "effect/http"
import { OtlpLogger, OtlpSerialization, OtlpTracer } from "effect/observability"

const resource = { serviceName: "my-app" }
const TelemetryLive = Layer.mergeAll(
	OtlpTracer.layer({ url: "http://127.0.0.1:27686/v1/traces", resource }),
	OtlpLogger.layer({ url: "http://127.0.0.1:27686/v1/logs", resource }),
).pipe(Layer.provide(OtlpSerialization.layerJson), Layer.provide(FetchHttpClient.layer))
```

Leave `compression` at its default. Botel doesn't accept compressed requests yet.

## Instrumentation

- Name the spans of a workflow with `Effect.fn("...")`.
- Add a few child spans around calls that can fail or take long.
- Log with `Effect.logInfo`, `Effect.logWarning` and `Effect.logError`.
- **Put values that you want to search for into annotations.** An object that you pass to `Effect.logInfo` becomes text in the body of the log, and attribute filters don't find it.
- Use the keys `debug.session`, `debug.hypothesis`, `debug.step` and `debug.label`.

## Debug blocks

`Effect.annotateLogs` adds attributes to a log, `Effect.annotateCurrentSpan` to the span around it. Put temporary code between the markers:

```ts
const doThing = Effect.fn("feature/doThing")(function* () {
	// #region botel debug
	const debug = { "debug.session": "abc123", "debug.hypothesis": "cache-miss", "debug.step": "entry" }
	yield* Effect.annotateCurrentSpan(debug)
	yield* Effect.logInfo("entered doThing").pipe(Effect.annotateLogs(debug))
	// #endregion botel debug
})
```

Keep the blocks until the fix is verified, then remove them with the cleanup script.
