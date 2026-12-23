import { Schema } from "effect"

/** The parts of a JSON schema that the contract uses. */
export interface JsonSchema {
	readonly type?: string
	readonly $ref?: string
	readonly description?: string
	readonly enum?: ReadonlyArray<string | number | boolean | null>
	readonly anyOf?: ReadonlyArray<JsonSchema>
	readonly allOf?: ReadonlyArray<JsonSchema>
	readonly items?: JsonSchema
	readonly properties?: { readonly [name: string]: JsonSchema }
	readonly required?: ReadonlyArray<string>
	readonly additionalProperties?: boolean | JsonSchema
}

const JsonSchema: Schema.Codec<JsonSchema> = Schema.suspend(() =>
	Schema.Struct({
		type: Schema.optionalKey(Schema.String),
		$ref: Schema.optionalKey(Schema.String),
		description: Schema.optionalKey(Schema.String),
		enum: Schema.optionalKey(Schema.Array(Schema.Union([Schema.String, Schema.Number, Schema.Boolean, Schema.Null]))),
		anyOf: Schema.optionalKey(Schema.Array(JsonSchema)),
		allOf: Schema.optionalKey(Schema.Array(JsonSchema)),
		items: Schema.optionalKey(JsonSchema),
		properties: Schema.optionalKey(Schema.Record(Schema.String, JsonSchema)),
		required: Schema.optionalKey(Schema.Array(Schema.String)),
		additionalProperties: Schema.optionalKey(Schema.Union([Schema.Boolean, JsonSchema])),
	}),
)

const Content = Schema.Record(Schema.String, Schema.Struct({ schema: JsonSchema }))

const Operation = Schema.Struct({
	operationId: Schema.String,
	summary: Schema.optionalKey(Schema.String),
	description: Schema.optionalKey(Schema.String),
	parameters: Schema.Array(Schema.Struct({ name: Schema.String, in: Schema.String, required: Schema.Boolean, schema: JsonSchema })),
	responses: Schema.Record(Schema.String, Schema.Struct({ content: Schema.optionalKey(Content) })),
})
export type Operation = typeof Operation.Type

export const OpenApiDocument = Schema.Struct({
	info: Schema.Struct({ title: Schema.String, description: Schema.optionalKey(Schema.String) }),
	paths: Schema.Record(Schema.String, Schema.Record(Schema.String, Operation)),
	components: Schema.Struct({ schemas: Schema.Record(Schema.String, JsonSchema) }),
})
export type OpenApiDocument = typeof OpenApiDocument.Type

export const descriptionOf = (schema: JsonSchema): string | undefined =>
	schema.description ?? schema.allOf?.find((part) => part.description !== undefined)?.description

/** The name of the schema that a reference points at. */
export const referenceOf = (schema: JsonSchema) => schema.$ref?.split("/").at(-1)

/** Effect's schema for a number also allows these three as text, which no answer has. */
const isOddNumber = (schema: JsonSchema) => schema.enum?.includes("NaN") === true

/** A schema in the notation of TypeScript, on one line. */
export const typeOf = (schema: JsonSchema): string => {
	const reference = referenceOf(schema)
	if (reference !== undefined) return reference
	if (schema.anyOf?.some(isOddNumber)) return "number"
	if (schema.anyOf) return schema.anyOf.map(typeOf).join(" | ")
	if (schema.enum) return schema.enum.map((value) => JSON.stringify(value)).join(" | ")
	if (schema.type === "array") {
		const item = typeOf(schema.items ?? {})
		return item.includes(" ") ? `Array<${item}>` : `${item}[]`
	}
	if (schema.properties) {
		const fields = Object.entries(schema.properties).map(([name, field]) => `${name}${schema.required?.includes(name) ? "" : "?"}: ${typeOf(field)}`)
		return `{ ${fields.join(", ")} }`
	}
	if (typeof schema.additionalProperties === "object") return `Record<string, ${typeOf(schema.additionalProperties)}>`
	return schema.type ?? "any JSON"
}
