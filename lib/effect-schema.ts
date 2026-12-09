import { Schema } from "effect";

/**
 * Bridges an Effect `Schema` into the Standard Schema + Standard JSON Schema shape eve's
 * `defineTool`, `defineWorkflowTool`, `defineExtension`, and `defineDynamicSchedules` accept as
 * `inputSchema`. eve validates tool input through `~standard.validate` and advertises the tool to
 * the model through `~standard.jsonSchema`, so one Effect schema drives both.
 *
 * Browser-safe: imports only `effect`'s `Schema`.
 */
export function toEveSchema<S extends Schema.Codec<any, any, never, never>>(schema: S) {
  return Schema.toStandardJSONSchemaV1(Schema.toStandardSchemaV1(schema));
}
