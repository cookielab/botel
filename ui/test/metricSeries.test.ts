import { get, type IncomingMessage } from "node:http"
import { buffer } from "node:stream/consumers"
import { gunzipSync } from "node:zlib"
import { AggregationTemporality, MeterProvider, PeriodicExportingMetricReader } from "@opentelemetry/sdk-metrics"
import { OTLPMetricExporter as JsonMetricExporter } from "@opentelemetry/exporter-metrics-otlp-http"
import { OTLPMetricExporter as ProtobufMetricExporter } from "@opentelemetry/exporter-metrics-otlp-proto"
import { resourceFromAttributes } from "@opentelemetry/resources"
import { Effect, Layer, Metric, Schema } from "effect"
import { FetchHttpClient } from "effect/http"
import { Otlp, OtlpSerialization } from "effect/observability"
import { expect, test } from "vitest"
import { MetricGroup } from "../src/domain.ts"
import { runBotel, startBotel, temporaryDatabase } from "./botel.ts"

const run = Effect.runPromise

/** The totals of the groups by their names. */
const totals = (groups: ReadonlyArray<MetricGroup>) => Object.fromEntries(groups.map(({ group, total }) => [group, total]))

/** What the steps have together, which is the total again. */
const summed = (group: MetricGroup, field: "increase" | "count") => group.points.reduce((sum, point) => sum + (point[field] ?? 0), 0)

test("metric points distinguish missing statistics from invalid JSON numbers", () => {
	const decode = Schema.decodeUnknownSync(Schema.toCodecJson(MetricGroup.fields.points))
	const time = "2026-01-01T00:00:00Z"
	expect(decode([{ time, last: 0, average: -1.5, extra: 1 }, { time, max: "Infinity" }])).toStrictEqual([
		{ time, last: 0, average: -1.5 }, { time, max: Infinity },
	])
	for (const average of [null, undefined, "1", Infinity]) {
		expect(() => decode([{ time }, { time, average }])).toThrow('[1]["average"]')
	}
})

test.each([
	// When it shuts down, the SDK sends the last value of a cumulative gauge again.
	["cumulative", AggregationTemporality.CUMULATIVE, JsonMetricExporter, (1 + 6 + 2 + 2) / 4],
	["delta", AggregationTemporality.DELTA, ProtobufMetricExporter, (1 + 6 + 2) / 3],
] as const)("%s metrics of the OpenTelemetry SDK give the numbers that were recorded", async (_name, temporalityPreference, Exporter, average) => {
	const database = temporaryDatabase()
	const { url, api } = await startBotel(database)
	const provider = new MeterProvider({
		resource: resourceFromAttributes({ "service.name": "shop", "service.instance.id": "a" }),
		readers: [new PeriodicExportingMetricReader({ exporter: new Exporter({ url: `${url}/v1/metrics`, temporalityPreference }), exportIntervalMillis: 60_000 })],
	})
	const meter = provider.getMeter("shop")
	const requests = meter.createCounter("requests")
	const open = meter.createUpDownCounter("open")
	const load = meter.createGauge("load")
	const duration = meter.createHistogram("duration", { unit: "ms" })
	for (let round = 0; round < 3; round++) {
		requests.add(10, { route: "/cart" })
		requests.add(5, { route: "/pay" })
		if (round === 2) requests.add(1, { route: "/new" })
		open.add(round === 0 ? 5 : -1)
		load.record([1, 6, 2][round]!)
		for (let i = 0; i < 30; i++) duration.record(7, { route: "/cart" })
		// The SDK's buckets include those from 5 to 10 and from 250 to 500.
		if (round < 2) for (let i = 0; i < 5; i++) duration.record(300, { route: "/cart" })
		// A start in the millisecond of the point means that it isn't known.
		await new Promise((passed) => setTimeout(passed, 20))
		await provider.forceFlush()
	}
	await provider.shutdown()

	const series = async (name: string, groupBy?: string) => {
		const { data } = await run(api.metricSeries({ query: { name, service: "shop", ...(groupBy === undefined ? {} : { groupBy }) } }))
		expect(data).toHaveLength(1)
		return data[0]!
	}
	const byRoute = await series("requests", "attr.route")
	expect(byRoute).toMatchObject({ type: "sum", isMonotonic: true, seriesCount: 3, leftOut: 0, skippedPoints: 0 })
	expect(byRoute.groups.map(({ group, total }) => [group, total.increase])).toEqual([["/cart", 30], ["/pay", 15], ["/new", 1]])
	for (const group of byRoute.groups) expect(summed(group, "increase")).toBeCloseTo(group.total.increase!, 6)
	expect(totals((await series("requests", "attr.service.instance.id")).groups)).toEqual({ a: { increase: 46, rate: expect.any(Number) } })
	expect((await series("open")).groups[0]!.total).toMatchObject({ last: 3, increase: 3 })
	expect((await series("load")).groups[0]!.total).toEqual({ last: 2, average, min: 1, max: 6 })
	const latency = (await series("duration", "attr.route")).groups[0]!
	// 90 values of 7 and 10 of 300. The median is value 50 of the 90, five ninths up its bucket. Nothing is above 300.
	expect(latency.total).toEqual({ count: 100, average: 36.3, p50: 7.77777777778, p95: 300, p99: 300 })
	expect(latency.isEstimate).toBe(true)
	expect(summed(latency, "count")).toBeCloseTo(100, 6)

	const attributes = await run(api.metricAttributes({ query: { name: "requests", service: "shop" } }))
	expect(attributes.data).toEqual([
		{ key: "route", valueCount: 3, values: ["/cart", "/new", "/pay"].map((value) => ({ value, count: 1 })) },
		{ key: "service.instance.id", valueCount: 1, values: [{ value: "a", count: 3 }] },
		{ key: "service.name", valueCount: 1, values: [{ value: "shop", count: 3 }] },
	])

	// The command has the same, from the file.
	const printed = JSON.parse((await runBotel(["metric-series", "requests", "shop", "groupBy=attr.route", "attr.service.instance.id=a", "attr.route=/pay", "step=1h"], database)).stdout)
	expect(printed.meta).toMatchObject({ step: 3600, truncated: false })
	expect(printed.data[0].groups.map(({ group, total }: MetricGroup) => [group, total.increase])).toEqual([["/pay", 15]])
	expect(JSON.parse((await runBotel(["metric-attributes", "requests", "shop"], database)).stdout)).toEqual(attributes.data)
	const pay = await (await fetch(`${url}/api/metrics/attributes?name=requests&key=route&attr.route=/pay`)).json()
	expect(pay.data).toEqual([{ key: "route", valueCount: 1, values: [{ value: "/pay", count: 1 }] }])
	expect(JSON.parse((await runBotel(["metric-attributes", "requests", "shop", "key=route", "attr.route=/pay"], database)).stdout)).toEqual(pay.data)
	expect((await fetch(`${url}/api/metrics/attributes?name=requests&attrContains.route=pay`)).status).toBe(400)
	expect(JSON.parse((await runBotel(["metric-attributes", "requests", "key=route", "limit=1"], database)).stdout)).toEqual([{ key: "route", valueCount: 3, values: [{ value: "/cart", count: 1 }] }])
}, 20_000)

test("metrics of Effect give the numbers that were recorded, with the quantiles of its summaries", async () => {
	const { url, api } = await startBotel(temporaryDatabase())
	const program = Effect.gen(function*() {
		yield* Metric.update(Metric.counter("orders"), 3)
		yield* Metric.update(Metric.gauge("load"), -0.25)
		const latency = Metric.histogram("latency", { boundaries: Metric.boundariesFromIterable([1, 10]) })
		for (const value of [0.5, 5, 50, 60]) yield* Metric.update(latency, value)
		for (const word of ["hit", "miss", "hit"]) yield* Metric.update(Metric.frequency("cache"), word)
		const wait = Metric.summary("wait", { maxAge: "1 minute", maxSize: 10, quantiles: [0, 0.5, 1] })
		for (const value of [1, 2, 3]) yield* Metric.update(wait, value)
	})
	await run(program.pipe(
		Effect.provide(Otlp.layer({ baseUrl: url, resource: { serviceName: "effect-shop" } }).pipe(Layer.provide(OtlpSerialization.layerJson), Layer.provide(FetchHttpClient.layer))),
		Effect.provideService(Metric.MetricRegistry, new Map()),
	))
	const groups = async (name: string, groupBy = "attr.key") => (await run(api.metricSeries({ query: { name, groupBy } }))).data[0]!.groups
	expect((await groups("orders"))[0]!.total.increase).toBe(3)
	expect((await groups("load"))[0]!.total).toEqual({ last: -0.25, average: -0.25, min: -0.25, max: -0.25 })
	expect((await groups("cache")).map(({ group, total }) => [group, total.increase])).toEqual([["hit", 2], ["miss", 1]])
	// Two of the four values are in the bucket above 10.
	expect((await groups("latency"))[0]!.total).toEqual({ count: 4, average: 28.875, p50: 10, p95: 10, p99: 10, atLeast: ["p95", "p99"] })
	const wait = (await groups("wait"))[0]!
	expect(wait.total).toEqual({ count: 3, average: 2 })
	expect(wait.points.at(-1)!.quantiles).toEqual([{ quantile: 0, value: 1 }, { quantile: 0.5, value: 2 }, { quantile: 1, value: 3 }])
})

test("large remote metric series use gzip and decode to the same data as on loopback", async () => {
	const { url } = await startBotel(temporaryDatabase(), { BOTEL_TRUSTED_HOSTS: "botel.test" })
	const now = Date.now() - 1000
	// End the gauge with NoRecordedValue so a new second between reads cannot add another point.
	const dataPoints = Array.from({ length: 901 }, (_, i) => ({ timeUnixNano: `${now - i * 1000}000000`, asInt: i, flags: i === 0 ? 1 : 0 }))
	const body = JSON.stringify({ resourceMetrics: [{ scopeMetrics: [{ metrics: [{ name: "load", gauge: { dataPoints } }] }] }] })
	expect((await fetch(`${url}/v1/metrics`, { method: "POST", body })).status).toBe(200)

	const series = `${url}/api/metrics/series?name=load&lookback=16m&step=1s`
	const local = await fetch(series, { headers: { "accept-encoding": "gzip" } })
	expect(local.headers.get("content-encoding")).toBeNull()
	const headers = { host: "botel.test", "accept-encoding": "gzip, deflate" }
	const remote = await new Promise<IncomingMessage>((resolve, reject) => {
		get(series, { headers }, resolve).on("error", reject)
	})
	expect(remote.headers["content-encoding"]).toBe("gzip")
	expect(remote.headers.vary).toBe("Accept-Encoding")
	// The time window in meta moves between requests.
	expect(JSON.parse(gunzipSync(await buffer(remote)).toString()).data).toEqual((await local.json()).data)
})

test("a query for metrics says what is wrong with it, and an answer how it was cut", async () => {
	const { url, api } = await startBotel(temporaryDatabase())
	const time = `${Date.now() - 1000}000000`
	const attribute = (key: string, stringValue: string) => ({ key, value: { stringValue } })
	const gauge = { name: "m", gauge: { dataPoints: Array.from({ length: 30 }, (_, i) => ({ timeUnixNano: time, asInt: i, attributes: [attribute("i", `${i}`)] })) } }
	const resourceMetrics = Array.from({ length: 12 }, (_, i) => ({ resource: { attributes: [attribute("service.name", `s${i}`)] }, scopeMetrics: [{ metrics: [gauge] }] }))
	expect((await fetch(`${url}/v1/metrics`, { method: "POST", body: JSON.stringify({ resourceMetrics }) })).status).toBe(200)

	for (const [query, reason] of [
		["", "Expected name=<metric>"],
		["name=m&groupBy=route", "attr.<key>"],
		["name=m&groupBy=attr.", "attr.<key>"],
		["name=m&step=5", "10s, 5m or 1h"],
		["name=m&attrContains.i=1", "no attrContains"],
		["name=m&limit=abc", "limit must be a number"],
	]) {
		const response = await fetch(`${url}/api/metrics/series?${query}`)
		expect({ query, status: response.status, body: await response.json() }).toEqual({ query, status: 400, body: { error: expect.stringContaining(reason!) } })
	}
	expect((await fetch(`${url}/api/metrics/attributes`)).status).toBe(400)

	const all = await run(api.metricSeries({ query: { name: "m", groupBy: "attr.i" } }))
	expect([all.data.length, all.meta.truncated, all.meta.step]).toEqual([10, true, 300])
	expect([all.data[0]!.groups.length, all.data[0]!.leftOut, all.data[0]!.groups[0]!.group]).toEqual([20, 10, "29"])
	// A thousand steps leave room for ten groups.
	const fine = await run(api.metricSeries({ query: { name: "m", service: "s1", groupBy: "attr.i", step: "1s", limit: 500, lookback: "12h" } }))
	expect(fine.meta).toMatchObject({ step: 60, truncated: false })
	expect(fine.data[0]!.groups.length + fine.data[0]!.leftOut).toBe(30)
	expect(fine.data[0]!.leftOut).toBeGreaterThan(10)
	expect((await run(api.metricSeries({ query: { name: "none" } }))).data).toEqual([])
})
