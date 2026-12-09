import { Effect, Schema } from "effect";
import { defineTool } from "eve/tools";
import { toEveSchema } from "../../../../lib/effect-schema";

/**
 * Deterministic policy rules for the mesh. The model gathers the facts; this tool decides, so the
 * same facts always get the same verdict and the verdict can be audited.
 */

const DATA_CLASSES = ["public", "internal", "aggregate", "personal", "sensitive-personal", "financial", "credentials"] as const;
const DESTINATIONS = ["workspace", "external-a2a", "mcp-client", "public"] as const;

type DataClass = (typeof DATA_CLASSES)[number];
type Destination = (typeof DESTINATIONS)[number];
type Severity = "low" | "medium" | "high" | "critical";

interface Finding {
  readonly rule: string;
  readonly severity: Severity;
  readonly detail: string;
}

const SEVERITY_WEIGHT: Record<Severity, number> = { low: 0.05, medium: 0.15, high: 0.35, critical: 1 };
/** Spend above this needs a person to approve it. */
const SPEND_REVIEW_USD = 1_000;
const SPEND_DENY_USD = 25_000;

const PolicyInputSchema = Schema.Struct({
  action: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(2_000)).annotate({
    description: "The proposed action in one or two sentences.",
  }),
  dataClasses: Schema.Array(Schema.Literals(DATA_CLASSES))
    .annotate({ description: "Every class of data the action reads or sends. Use the riskier class when unsure." })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  destination: Schema.Literals(DESTINATIONS).annotate({
    description: "Where the data or result goes: stays in the workspace, an external A2A peer, an MCP client, or public.",
  }),
  humanApproved: Schema.Boolean.annotate({ description: "Whether a person has already approved this action." }).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(false)),
  ),
  amountUsd: Schema.optionalKey(
    Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
      description: "Money the action spends or commits, if any.",
    }),
  ),
  delegationDepth: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
    .annotate({ description: "How many agent hops the request has already crossed before this action." })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed(0))),
});

const inputSchema = toEveSchema(PolicyInputSchema);

type PolicyInput = typeof PolicyInputSchema.Type;

function evaluatePolicy(input: PolicyInput) {
  const findings: Finding[] = [];
  const controls = new Set<string>();
  const classes = new Set<DataClass>(input.dataClasses);
  const leaves = input.destination !== "workspace";
  const destination: Destination = input.destination;

  if (classes.has("credentials")) {
    findings.push({ rule: "no-credential-transfer", severity: "critical", detail: "Credentials must never be sent to another agent or client." });
  }
  if (classes.has("sensitive-personal") && leaves) {
    findings.push({
      rule: "sensitive-personal-stays-internal",
      severity: "critical",
      detail: `Sensitive personal data can't go to ${destination}.`,
    });
  }
  if (classes.has("personal") && leaves) {
    findings.push({
      rule: "personal-data-egress",
      severity: "high",
      detail: `Personal data leaving the workspace (${destination}) needs minimization and approval.`,
    });
    controls.add("Remove or pseudonymize direct identifiers before sending.");
    controls.add("Human approval (governed_federation).");
  }
  if ((classes.has("internal") || classes.has("financial")) && (destination === "external-a2a" || destination === "public")) {
    findings.push({
      rule: "internal-figures-egress",
      severity: destination === "public" ? "high" : "medium",
      detail: `Internal or financial figures going to ${destination}.`,
    });
    controls.add("Share aggregates only, not row-level records.");
    if (destination === "external-a2a") controls.add("Human approval (governed_federation).");
  }
  if (input.amountUsd !== undefined && input.amountUsd >= SPEND_DENY_USD) {
    findings.push({ rule: "spend-ceiling", severity: "critical", detail: `Spend of $${input.amountUsd} exceeds the $${SPEND_DENY_USD} ceiling.` });
  } else if (input.amountUsd !== undefined && input.amountUsd >= SPEND_REVIEW_USD) {
    findings.push({ rule: "spend-review", severity: "medium", detail: `Spend of $${input.amountUsd} needs approval.` });
    controls.add("Human approval of the spend.");
  }
  if (input.delegationDepth >= 3) {
    findings.push({
      rule: "delegation-depth",
      severity: "medium",
      detail: `The request has already crossed ${input.delegationDepth} agent hops; provenance is hard to audit.`,
    });
    controls.add("Confirm the original requester before acting.");
  }
  if (destination === "public" && findings.length === 0 && !classes.has("public") && classes.size > 0) {
    findings.push({ rule: "publication", severity: "low", detail: "Publishing non-public material; confirm it is cleared." });
  }

  const raw = findings.reduce((sum, finding) => sum + SEVERITY_WEIGHT[finding.severity], 0);
  const riskScore = Math.min(1, Math.round(raw * 100) / 100);
  const hasCritical = findings.some((finding) => finding.severity === "critical");
  const needsReview = findings.some((finding) => finding.severity === "high" || finding.severity === "medium");

  let verdict: "allow" | "review" | "deny";
  if (hasCritical) verdict = "deny";
  else if (needsReview && !input.humanApproved) verdict = "review";
  else verdict = "allow";

  return {
    verdict,
    riskScore,
    findings,
    requiredControls: verdict === "allow" ? [] : [...controls],
    compliant: verdict === "allow",
    evaluatedAt: new Date().toISOString(),
  };
}

export default defineTool({
  description:
    "Apply the mesh's deterministic data-handling, delegation, and spend rules to a proposed action. Returns verdict (allow, review, deny), riskScore 0-1, findings, and requiredControls.",
  inputSchema,
  // eve already decoded the input through the schema (defaults applied); decode again with Effect so
  // direct callers and replays get the same defaults and bounds.
  execute: (input) =>
    Effect.runSync(
      Schema.decodeUnknownEffect(PolicyInputSchema)(input).pipe(
        Effect.map(evaluatePolicy),
        Effect.withSpan("bridge.verifier.policyCheck"),
      ),
    ),
});
