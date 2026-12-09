import { defineInstrumentation } from "eve/instrumentation";

/**
 * Structured log lines for federation calls: workspace subagents, `a2a_<peer>` tools, governed
 * delegation, and Code Mode programs. Metadata only (names, durations, outcomes, error codes);
 * the trace policy keeps prompts and tool payloads out except during local development.
 */
const FEDERATION_CALL = /^(analyst|verifier|a2a_.+|governed_federation|workflow)$/;

interface CallStart {
  readonly name: string;
  readonly startedAt: number;
}

export default defineInstrumentation({
  tracePolicy: ({ environment }) => ({
    emit: true,
    recordInputs: environment === "development",
    recordOutputs: environment === "development",
  }),
  events: {
    "call.requested": (event, ctx) => {
      if (!FEDERATION_CALL.test(event.toolName)) return;
      ctx.state.set({ name: event.toolName, startedAt: Date.now() } satisfies CallStart);
    },
    "call.settled": (event, ctx) => {
      const started = ctx.state.get() as CallStart | undefined;
      if (started === undefined) return;
      console.info(
        JSON.stringify({
          kind: "bridge.federation.call",
          call: started.name,
          outcome: event.outcome,
          durationMs: Date.now() - started.startedAt,
          sessionId: event.scope.sessionId,
          ...(event.errorCode !== undefined && { errorCode: event.errorCode }),
        }),
      );
    },
  },
});
