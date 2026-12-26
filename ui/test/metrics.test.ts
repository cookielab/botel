import { DatabaseSync } from "node:sqlite"
import { gzipSync } from "node:zlib"
import { diag, ValueType } from "@opentelemetry/api"
import { OTLPMetricExporter as JsonMetricExporter } from "@opentelemetry/exporter-metrics-otlp-http"
import { OTLPMetricExporter as ProtobufMetricExporter } from "@opentelemetry/exporter-metrics-otlp-proto"
import { resourceFromAttributes } from "@opentelemetry/resources"
import { AggregationTemporality, AggregationType, DataPointType, MeterProvider, PeriodicExportingMetricReader, type ResourceMetrics } from "@opentelemetry/sdk-metrics"
import { Effect, Layer, Metric } from "effect"
import { FetchHttpClient } from "effect/http"
import { OtlpMetrics, OtlpSerialization } from "effect/observability"
import { expect, onTestFinished, test } from "vitest"
import { runBotel, startBotel, temporaryDatabase } from "./botel.ts"

const run = Effect.runPromise

/** Every point in the database with what its series and metric say, integers as `bigint`. */
const points = (database: string) => {
	const probe = new DatabaseSync(database, { readOnly: true, readBigInts: true })
	const rows = probe.prepare(`
		SELECT m.name, m.type, m.unit, m.description, m.temporality, m.is_monotonic, m.service_name, m.scope_name, m.scope_version, s.attributes_json,
			p.start_time_ms, p.time_ms, p.value, p.count, p.sum, p.min, p.max, p.distribution_json
		FROM metric_points p JOIN metric_series s ON s.id = p.series_id JOIN metrics m ON m.id = s.metric_id
	`).all().map((row) => ({ ...row }))
	probe.close()
	return rows
}

const sorted = (rows: ReadonlyArray<object>) => rows.map((row) => JSON.stringify(row, (_key, value) => typeof value === "bigint" ? Number(value) : value)).sort()

const post = async (url: string, metrics: unknown, headers: Record<string, string> = {}) => {
	const body = JSON.stringify({ resourceMetrics: [{ scopeMetrics: [{ metrics }] }] })
	const response = await fetch(`${url}/v1/metrics`, {
		method: "POST",
		headers: { "content-type": "application/json", ...headers },
		body: headers["content-encoding"] === "gzip" ? gzipSync(body) : body,
	})
	return { status: response.status, body: await response.json() }
}

const now = () => `${Date.now()}000000`

test.each([["cumulative", AggregationTemporality.CUMULATIVE], ["delta", AggregationTemporality.DELTA]] as const)("the OpenTelemetry SDK sends %s metrics in JSON and protobuf, and the database holds each value", async (temporality, preference) => {
	const databases = [temporaryDatabase(), temporaryDatabase()] as const
	const [json, protobuf] = await Promise.all(databases.map((database) => startBotel(database)))
	const exporters = [
		new JsonMetricExporter({ url: `${json!.url}/v1/metrics`, temporalityPreference: preference }),
		new ProtobufMetricExporter({ url: `${protobuf!.url}/v1/metrics`, temporalityPreference: preference }),
	]
	const collected: Array<ResourceMetrics> = []
	const provider = new MeterProvider({
		resource: resourceFromAttributes({ "service.name": "shop", replicas: 3 }),
		views: [{ instrumentName: "size", aggregation: { type: AggregationType.EXPLICIT_BUCKET_HISTOGRAM, options: { boundaries: [], recordMinMax: false } } }],
		readers: [new PeriodicExportingMetricReader({
			// Both get the same points, which are kept to compare.
			exporter: {
				export: (metrics, done) => {
					collected.push(structuredClone({ scopeMetrics: metrics.scopeMetrics }) as ResourceMetrics)
					const results = exporters.map((exporter) => new Promise<{ code: number }>((exported) => exporter.export(metrics, exported)))
					void Promise.all(results).then((all) => done(all.find(({ code }) => code !== 0) ?? all[0]!))
				},
				forceFlush: async () => void await Promise.all(exporters.map((exporter) => exporter.forceFlush())),
				shutdown: async () => void await Promise.all(exporters.map((exporter) => exporter.shutdown())),
				selectAggregationTemporality: () => preference,
			},
			exportIntervalMillis: 60_000,
		})],
	})
	const meter = provider.getMeter("cart", "1.2.3")
	const requests = meter.createCounter("requests", { description: "Requests by route", unit: "1", valueType: ValueType.INT })
	const cost = meter.createCounter("cost", { unit: "s" })
	const open = meter.createUpDownCounter("open", { valueType: ValueType.INT })
	const temperature = meter.createGauge("temperature")
	const large = meter.createGauge("large", { valueType: ValueType.INT })
	const duration = meter.createHistogram("duration", { unit: "ms" })
	const size = meter.createHistogram("size")
	for (let round = 0; round < 3; round++) {
		requests.add(5 + round, { route: "/cart", method: "GET" })
		requests.add(1, { method: "POST", route: "/cart" })
		cost.add(0.1)
		open.add(round === 0 ? 2 : -3)
		temperature.record([21.7, Number.NaN, Number.NEGATIVE_INFINITY][round]!)
		large.record(-Number.MAX_SAFE_INTEGER)
		for (const value of [0, 3.5, 12, 99_999]) duration.record(value * (round + 1), { route: "/cart" })
		size.record(7.25)
		await provider.forceFlush()
		// Another millisecond.
		await new Promise((passed) => setTimeout(passed, 5))
	}
	await provider.shutdown()

	const milliseconds = ([seconds, nanos]: readonly [number, number]) => seconds * 1000 + Math.floor(nanos / 1e6)
	const types = { [DataPointType.GAUGE]: "gauge", [DataPointType.SUM]: "sum", [DataPointType.HISTOGRAM]: "histogram", [DataPointType.EXPONENTIAL_HISTOGRAM]: "" }
	const number = (value: number | undefined) => value === undefined ? null : Number.isNaN(value) ? "NaN" : value
	const sent = collected.flatMap(({ scopeMetrics }) => scopeMetrics.flatMap(({ metrics }) => metrics.flatMap((metric) =>
		metric.dataPoints.map(({ attributes, startTime, endTime, value }) => ({
			name: metric.descriptor.name,
			type: types[metric.dataPointType],
			unit: metric.descriptor.unit || null,
			description: metric.descriptor.description || null,
			temporality: metric.dataPointType === DataPointType.GAUGE ? null : temporality,
			is_monotonic: metric.dataPointType === DataPointType.SUM ? Number(metric.isMonotonic) : null,
			service_name: "shop",
			scope_name: "cart",
			scope_version: "1.2.3",
			attributes_json: JSON.stringify(Object.fromEntries(Object.entries(attributes).sort())),
			start_time_ms: milliseconds(startTime),
			time_ms: milliseconds(endTime),
			value: typeof value === "number" ? number(value) : null,
			count: typeof value === "number" ? null : value.count,
			sum: typeof value === "number" ? null : number(value.sum),
			min: typeof value === "number" ? null : number(value.min),
			max: typeof value === "number" ? null : number(value.max),
			distribution_json: typeof value === "number" || !("buckets" in value) ? null : JSON.stringify({ bounds: value.buckets.boundaries, counts: value.buckets.counts }),
		})))))
	expect(new Set(sent.map(({ name }) => name))).toEqual(new Set(["requests", "cost", "open", "temperature", "large", "duration", "size"]))
	for (const database of databases) expect(sorted(points(database))).toEqual(sorted(sent))
	const answers = await Promise.all([json!, protobuf!].map(({ api }) => run(api.metrics({ query: { service: "shop" } }))))
	expect(answers[0]).toEqual(answers[1])
	expect(answers[0]!.data.find(({ name }) => name === "requests")).toEqual({
		name: "requests", serviceName: "shop", type: "sum", unit: "1", description: "Requests by route", temporality, isMonotonic: true, seriesCount: 2,
		lastPointAt: new Date(Math.max(...sent.map(({ time_ms }) => time_ms))).toISOString(),
	})
})

test.each([["JSON", OtlpSerialization.layerJson], ["protobuf", OtlpSerialization.layerProtobuf]] as const)("Effect sends every kind of metric in %s", async (_name, serialization) => {
	const database = temporaryDatabase()
	const { url } = await startBotel(database)
	const startedAt = Date.now()
	const program = Effect.gen(function*() {
		yield* Metric.update(Metric.counter("orders", { description: "Orders", attributes: { shop: "a" } }), 3)
		yield* Metric.update(Metric.counter("bytes", { bigint: true, incremental: true }), 9_007_199_254_740_993n)
		yield* Metric.update(Metric.gauge("load"), -0.25)
		const latency = Metric.histogram("latency", { attributes: { unit: "milliseconds" }, boundaries: Metric.boundariesFromIterable([1, 10]) })
		for (const value of [0.5, 5, 50, 60]) yield* Metric.update(latency, value)
		for (const word of ["hit", "miss", "hit"]) yield* Metric.update(Metric.frequency("cache"), word)
		const wait = Metric.summary("wait", { maxAge: "1 minute", maxSize: 10, quantiles: [0, 0.5, 1] })
		for (const value of [1, 2, 3]) yield* Metric.update(wait, value)
	})
	// The layer sends what there is when it ends.
	await run(program.pipe(
		Effect.provide(OtlpMetrics.layer({ url: `${url}/v1/metrics`, resource: { serviceName: "effect-shop" } }).pipe(Layer.provide(serialization), Layer.provide(FetchHttpClient.layer))),
		Effect.provideService(Metric.MetricRegistry, new Map()),
	))
	const stored = points(database)
	for (const { start_time_ms, time_ms } of stored) {
		// Effect's clock for nanoseconds is not the one of `Date`, and they can differ by some milliseconds.
		expect(Math.abs(Number(start_time_ms) - startedAt)).toBeLessThan(5_000)
		expect(Number(time_ms)).toBeGreaterThanOrEqual(Number(start_time_ms))
	}
	const values = Object.fromEntries(stored.map((row) => [`${row["name"]} ${row["attributes_json"]}`, [row["type"], row["temporality"], row["value"], row["count"], row["sum"], row["min"], row["max"], row["distribution_json"]]]))
	expect(values).toEqual({
		'orders {"shop":"a"}': ["sum", "cumulative", 3n, null, null, null, null, null],
		"bytes {}": ["sum", "cumulative", 9_007_199_254_740_993n, null, null, null, null, null],
		"load {}": ["gauge", null, -0.25, null, null, null, null, null],
		'latency {"unit":"milliseconds"}': ["histogram", "cumulative", null, 4n, 115.5, 0.5, 60n, '{"bounds":[1,10],"counts":[1,1,2]}'],
		'cache {"key":"hit"}': ["sum", "cumulative", 2n, null, null, null, null, null],
		'cache {"key":"miss"}': ["sum", "cumulative", 1n, null, null, null, null, null],
		"wait {}": ["summary", null, null, 3n, 6n, null, null, '{"quantiles":[0,0.5,1],"values":[1,2,3]}'],
	})
})

test("exponential histograms are left out, the exporter hears of it, and the rest of the request is stored", async () => {
	const database = temporaryDatabase()
	const { url } = await startBotel(database)
	const exponential = { name: "e", exponentialHistogram: { aggregationTemporality: 2, dataPoints: [{ timeUnixNano: now(), count: 1, scale: 0 }, { timeUnixNano: now() }] } }
	const gauge = { name: "g", gauge: { dataPoints: [{ timeUnixNano: now(), asInt: 1 }] } }
	expect(await post(url, [exponential, gauge], { "content-encoding": "gzip" })).toEqual({
		status: 200,
		body: { insertedPoints: 1, partialSuccess: { rejectedDataPoints: "2", errorMessage: expect.stringContaining("2 of exponential histograms") } },
	})
	expect(await post(url, [gauge])).toEqual({ status: 200, body: { insertedPoints: 1 } })
	expect(points(database)).toHaveLength(1)

	const warnings: Array<string> = []
	const ignore = () => {}
	diag.setLogger({ error: ignore, info: ignore, debug: ignore, verbose: ignore, warn: (...parts) => void warnings.push(parts.map((part) => typeof part === "string" ? part : JSON.stringify(part)).join(" ")) })
	onTestFinished(() => diag.disable())
	for (const Exporter of [JsonMetricExporter, ProtobufMetricExporter]) {
		const provider = new MeterProvider({
			views: [{ instrumentName: "*", aggregation: { type: AggregationType.EXPONENTIAL_HISTOGRAM } }],
			readers: [new PeriodicExportingMetricReader({ exporter: new Exporter({ url: `${url}/v1/metrics` }), exportIntervalMillis: 60_000 })],
		})
		provider.getMeter("m").createHistogram("h").record(1)
		await provider.shutdown()
	}
	expect(warnings).toEqual([expect.stringContaining("1 of exponential histograms"), expect.stringContaining("1 of exponential histograms")])
	expect(points(database)).toHaveLength(1)
})

test("a request that would store too much is refused, and a full batch of a Collector is not", async () => {
	const { url, output } = await startBotel(temporaryDatabase())
	const point = (route: number) => ({ timeUnixNano: now(), asDouble: 1.5, attributes: [{ key: "route", value: { stringValue: `/${route}` } }] })
	const batch = Array.from({ length: 8192 }, (_, i) => point(i))
	expect(await post(url, [{ name: "m", gauge: { dataPoints: batch } }])).toEqual({ status: 200, body: { insertedPoints: 8192 } })
	const refused = { status: 413, body: { error: expect.stringContaining("would store over 320 MB") } }
	expect(await post(url, [{ name: "m", gauge: { dataPoints: Array(400_000).fill({}) } }])).toEqual(refused)
	// Every metric stores the attributes of its resource.
	const resource = { attributes: [{ key: "k", value: { stringValue: "x".repeat(1_000_000) } }] }
	const metrics = Array.from({ length: 400 }, (_, i) => ({ name: `m${i}`, gauge: { dataPoints: [point(0)] } }))
	const response = await fetch(`${url}/v1/metrics`, { method: "POST", body: JSON.stringify({ resourceMetrics: [{ resource, scopeMetrics: [{ metrics }] }] }) })
	expect({ status: response.status, body: await response.json() }).toEqual(refused)
	expect(output.stderr).toContain("botel: refused telemetry: the request would store over 320 MB")
}, 20_000)

test("the metrics that exist are listed over HTTP and on the command line", async () => {
	const database = temporaryDatabase()
	const { url, api } = await startBotel(database)
	const old = { timeUnixNano: `${Date.now() - 3 * 3_600_000}000000`, asInt: 1 }
	await post(url, [{ name: "a", unit: "By", gauge: { dataPoints: [old] } }, { name: "b", gauge: { dataPoints: [{ timeUnixNano: now(), asInt: 1 }] } }])
	const names = async (query: { service?: string; lookback?: string; limit?: number }) => {
		const { data, meta } = await run(api.metrics({ query }))
		return [data.map(({ name }) => name).join(), meta.lookback, meta.truncated]
	}
	expect(await names({})).toEqual(["a,b", "1d", false])
	expect(await names({ lookback: "1h" })).toEqual(["b", "1h", false])
	expect(await names({ limit: 1 })).toEqual(["a", "1d", true])
	expect(await names({ service: "other" })).toEqual(["", "1d", false])
	expect((await fetch(`${url}/api/metrics?limit=abc`)).status).toBe(400)
	const { data } = await run(api.metrics({ query: {} }))
	expect(data[0]).toEqual({ name: "a", serviceName: "unknown", type: "gauge", unit: "By", description: null, temporality: null, isMonotonic: null, seriesCount: 1, lastPointAt: new Date(Number(old.timeUnixNano.slice(0, -6))).toISOString() })
	expect(JSON.parse((await runBotel(["metrics"], database)).stdout)).toEqual(data)
	expect(JSON.parse((await runBotel(["metrics", "other"], database)).stdout)).toEqual([])
})
