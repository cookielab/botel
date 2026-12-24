# Effect notes

Use these only if the target repo already uses Effect or `@effect/*`.

## Runtime

- Look at the existing runtime and its observability setup before you add anything.
- If the repo already exports OTLP, change only the URLs.
- Otherwise use the exporters in `effect` itself, `effect/observability` in Effect 4.2, before you add OpenTelemetry packages.
- Provide telemetry once, in the main runtime, not for each feature or request.

`Otlp.layer` sends traces, logs and metrics:

```ts
import { Layer } from "effect"
import { FetchHttpClient } from "effect/http"
import { Otlp, OtlpSerialization } from "effect/observability"

const TelemetryLive = Otlp.layer({
	baseUrl: "http://127.0.0.1:27686",
	resource: { serviceName: "my-app" },
}).pipe(Layer.provide(OtlpSerialization.layerJson), Layer.provide(FetchHttpClient.layer))
```

## Instrumentation

- Name the spans of a workflow with `Effect.fn("...")`.
- Add a few child spans around calls that can fail or take long.
- Log with `Effect.logInfo`, `Effect.logWarning` and `Effect.logError`.
- **Put values that you want to search for into annotations.** An object that you pass to `Effect.logInfo` becomes text in the body of the log, and attribute filters don't find it.
- Count and time what happens often with `Metric.counter` and `Metric.histogram`, and tell cases apart with `attributes`, such as the route. `/api/metrics/series` groups by them.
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
