import { Layer, Schema } from "effect"
import { Component, Head, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { GetOpenApi } from "../client.ts"
import { Loaded, Refresh } from "../components/shared.ts"
import { descriptionOf, type JsonSchema, type OpenApiDocument, type Operation, typeOf } from "../openapiDocument.ts"

const DocsPageMessage = UiSchema.TaggedEnum({ ClickedRetry: {} })

const schemaId = (name: string) => `schema-${name}`

export const DocsPageNoDeps = Html.component({
	name: "DocsPage",
	model: Schema.Struct({}),
	message: DocsPageMessage,
	queries: { document: { query: GetOpenApi, args: () => ({}) } },
}).make({
	init: () => ({}),
	update: ($) => $.run(Refresh.make()),
	head: () => [Head.title("API reference")],
	view: (h) => {
		/** A type in which the names of schemas link to them. */
		const type = (schema: JsonSchema, schemas: OpenApiDocument["components"]["schemas"]) =>
			h.code.class("font-mono text-xs/5 wrap-anywhere").children(
				typeOf(schema).split(/\b/).map((word, index) =>
					Object.hasOwn(schemas, word) ? h.a.key(`${index}`).attrs({ href: `#${schemaId(word)}`, rel: "external" }).class("text-teal underline").children(word) : word
				),
			)

		const field = (name: string, isRequired: boolean, schema: JsonSchema, schemas: OpenApiDocument["components"]["schemas"]) =>
			h.div.key(name).class("grid gap-x-4 border-t border-line py-2 sm:grid-cols-[12rem_1fr]").children(
				h.dt.class("font-mono text-xs/5 wrap-anywhere").children(name, isRequired && h.span.class("block font-sans text-ink-3").children("required")),
				h.dd(type(schema, schemas), descriptionOf(schema) !== undefined && h.p.class("text-ink-2").children(descriptionOf(schema))),
			)

		const endpoint = (method: string, path: string, operation: Operation, schemas: OpenApiDocument["components"]["schemas"]) =>
			h.section.key(operation.operationId).id(operation.operationId).attr("aria-labelledby", `${operation.operationId}-title`).class("scroll-mt-4 border-b border-line py-6").children(
				h.h2.id(`${operation.operationId}-title`).class("text-base font-medium").children(operation.summary ?? operation.operationId),
				h.p.class("my-1 font-mono text-xs/5 wrap-anywhere").children(h.span.class("mr-2 text-ink-3").children(method.toUpperCase()), path),
				h.p.class("max-w-prose text-ink-2").children(operation.description),
				operation.parameters.length > 0 && [
					h.h3.class("mt-4 mb-1 font-medium").children("Parameters"),
					h.dl(operation.parameters.map((parameter) => field(parameter.name, parameter.required, parameter.schema, schemas))),
				],
				h.h3.class("mt-4 mb-1 font-medium").children("Answers"),
				h.dl(
					Object.entries(operation.responses).map(([status, { content }]) => {
						const [kind, answer] = Object.entries(content ?? {})[0] ?? []
						return h.div.key(status).class("grid grid-cols-[3rem_1fr] gap-x-4 border-t border-line py-2").children(
							h.dt.class("tabular-nums").children(status),
							h.dd(kind === "text/plain" ? "Text" : answer === undefined ? "Nothing" : type(answer.schema, schemas)),
						)
					}),
				),
			)

		const reference = ({ info, paths, components: { schemas } }: OpenApiDocument) => {
			const endpoints = Object.entries(paths).flatMap(([path, methods]) => Object.entries(methods).map(([method, operation]) => ({ path, method, operation })))
			const link = (id: string, label: string) => h.li.key(id).children(h.a.attrs({ href: `#${id}`, rel: "external" }).class("block rounded px-2 py-1 text-ink-2 hover:bg-raised/50 hover:text-ink").children(label))
			return h.div.class("flex flex-1 flex-col md:flex-row").children(
				h.nav.attr("aria-label", "Contents").class("hidden shrink-0 border-r border-line md:block md:w-60").children(
					h.div.class("sticky top-0 max-h-dvh overflow-y-auto p-2").children(
						h.p.class("px-2 py-1 font-medium").children("Routes"),
						h.ul(endpoints.map(({ operation }) => link(operation.operationId, operation.summary ?? operation.operationId))),
						h.p.class("mt-3 px-2 py-1 font-medium").children("Schemas"),
						h.ul(Object.keys(schemas).map((name) => link(schemaId(name), name))),
					),
				),
				h.div.class("min-w-0 flex-1 px-4 py-6 md:px-8").children(
					h.div.class("max-w-4xl").children(
						h.h1.class("mb-1 text-xl font-medium").children("API reference"),
						h.p.class("mb-2 max-w-prose text-ink-2").children(info.description),
						h.p.class("max-w-prose text-ink-2").children("The same as a file for tools: ", h.a.attrs({ href: "/openapi.json", rel: "external" }).class("text-teal underline").children("openapi.json")),
						endpoints.map(({ path, method, operation }) => endpoint(method, path, operation, schemas)),
						h.h2.class("mt-8 text-xl font-medium").children("Schemas"),
						Object.entries(schemas).map(([name, schema]) =>
							h.section.key(name).id(schemaId(name)).attr("aria-labelledby", `${schemaId(name)}-title`).class("scroll-mt-4 pt-6").children(
								h.h3.id(`${schemaId(name)}-title`).class("mb-1 text-base font-medium").children(name),
								h.dl(Object.entries(schema.properties ?? {}).map(([key, value]) => field(key, schema.required?.includes(key) === true, value, schemas))),
							)
						),
					),
				),
			)
		}

		return h.div.class("flex flex-1 flex-col").children(
			Loaded(h, h.queries.document, { what: "the API reference", isPage: true, retry: DocsPageMessage.ClickedRetry(), children: reference }),
		)
	},
})

export const DocsPage = DocsPageNoDeps.pipe(Component.provide(Layer.merge(GetOpenApi.layer, Refresh.layer)))
