import { defineCatalog, type Spec } from "@json-render/core";
import { schema } from "@json-render/react/schema";
import { shadcnComponentDefinitions } from "@json-render/shadcn/catalog";
import { Option, Schema } from "effect";

/**
 * Generative UI for hub replies. The catalog holds only prebuilt `@json-render/shadcn` definitions;
 * every spec the hub writes into chat is decoded with an Effect `Schema` first, so none can reach
 * the renderer malformed.
 *
 * Pure and browser-safe: no React, no `node:*`, no clock reads.
 */
export const meshCatalog = defineCatalog(schema, {
  components: {
    Card: shadcnComponentDefinitions.Card,
    Stack: shadcnComponentDefinitions.Stack,
    Grid: shadcnComponentDefinitions.Grid,
    Heading: shadcnComponentDefinitions.Heading,
    Text: shadcnComponentDefinitions.Text,
    Badge: shadcnComponentDefinitions.Badge,
    Alert: shadcnComponentDefinitions.Alert,
    Table: shadcnComponentDefinitions.Table,
    Progress: shadcnComponentDefinitions.Progress,
    Separator: shadcnComponentDefinitions.Separator,
    Accordion: shadcnComponentDefinitions.Accordion,
    Tabs: shadcnComponentDefinitions.Tabs,
  },
  actions: {},
});

export const GEN_UI_COMPONENTS = [
  "Card",
  "Stack",
  "Grid",
  "Heading",
  "Text",
  "Badge",
  "Alert",
  "Table",
  "Progress",
  "Separator",
  "Accordion",
  "Tabs",
] as const;
export type GenUiComponent = (typeof GEN_UI_COMPONENTS)[number];

// ---------------------------------------------------------------------------------------------
// Spec schema
// ---------------------------------------------------------------------------------------------

const ElementSchema = Schema.Struct({
  type: Schema.Literals(GEN_UI_COMPONENTS),
  props: Schema.Record(Schema.String, Schema.Unknown),
  children: Schema.optionalKey(Schema.Array(Schema.String)),
});

/**
 * A flat json-render spec limited to the mesh catalog. The filter rejects a spec whose root or
 * child keys point at elements it doesn't define, which the renderer would otherwise drop silently.
 */
export const JsonRenderSpecSchema = Schema.Struct({
  root: Schema.String.check(Schema.isMinLength(1)),
  elements: Schema.Record(Schema.String, ElementSchema),
  state: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
}).check(
  Schema.makeFilter((spec) => {
    const issues: Schema.FilterIssue[] = [];
    if (!(spec.root in spec.elements)) {
      issues.push({ path: ["root"], issue: `root "${spec.root}" is not an element` });
    }
    for (const [key, element] of Object.entries(spec.elements)) {
      for (const child of element.children ?? []) {
        if (!(child in spec.elements)) {
          issues.push({ path: ["elements", key, "children"], issue: `unknown child "${child}"` });
        }
      }
    }
    return issues;
  }),
);
export type JsonRenderSpec = typeof JsonRenderSpecSchema.Type;

const decodeSpec = Schema.decodeUnknownOption(JsonRenderSpecSchema);
const decodeSpecJson = Schema.decodeUnknownOption(Schema.fromJsonString(JsonRenderSpecSchema));

/** Copies a decoded (deeply readonly) spec into the mutable shape `@json-render/react` takes. */
function toSpec(decoded: JsonRenderSpec): Spec {
  const elements: Spec["elements"] = {};
  for (const [key, element] of Object.entries(decoded.elements)) {
    elements[key] = { type: element.type, props: { ...element.props }, children: [...(element.children ?? [])] };
  }
  return decoded.state ? { root: decoded.root, elements, state: { ...decoded.state } } : { root: decoded.root, elements };
}

/** Decodes an unknown value as a mesh-catalog spec; `null` when it isn't one. */
export function decodeJsonRenderSpec(value: unknown): Spec | null {
  return Option.match(decodeSpec(value), { onNone: () => null, onSome: toSpec });
}

// ---------------------------------------------------------------------------------------------
// Specs inside chat markdown
// ---------------------------------------------------------------------------------------------

const SPEC_FENCE = /```(?:json-render|jsonrender|json-ui)[^\n]*\n([\s\S]*?)\n?```/g;
const OPEN_SPEC_FENCE = /```(?:json-render|jsonrender|json-ui)[^\n]*(?:\n[\s\S]*)?$/;

export interface ExtractedSpecs {
  /** The markdown with every spec fence removed, ready for Streamdown. */
  readonly markdown: string;
  /** Specs that decoded, in document order. */
  readonly specs: readonly Spec[];
  /** Fences whose body did not decode; they are left out of `markdown` too. */
  readonly invalid: number;
  /** A spec fence is still open (the reply is streaming); its partial body was left out. */
  readonly pending: boolean;
}

/**
 * Pulls ```json-render fences out of a chat reply and decodes each body as a mesh-catalog spec.
 * A fence that is still streaming is withheld rather than shown as half a code block.
 */
export function extractJsonRenderSpecs(markdown: string): ExtractedSpecs {
  const specs: Spec[] = [];
  let invalid = 0;
  let rest = markdown.replace(SPEC_FENCE, (_match, body: string) => {
    const decoded = decodeSpecJson(body.trim());
    if (Option.isSome(decoded)) specs.push(toSpec(decoded.value));
    else invalid += 1;
    return "";
  });
  const open = OPEN_SPEC_FENCE.exec(rest);
  if (open) rest = rest.slice(0, open.index);
  return {
    markdown: rest.replace(/\n{3,}/g, "\n\n").trim(),
    specs,
    invalid,
    pending: open !== null,
  };
}
