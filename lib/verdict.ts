/**
 * The verifier opens every answer with `Verdict: <allow|review|deny> (risk <score>)` (see
 * agents/verifier/agent/instructions.md). Reads that line back from its reply text.
 */
export function parseVerdictLine(text: string): { verdict: "allow" | "review" | "deny"; riskScore: number } | undefined {
  const match = /Verdict:\s*\**\s*(allow|review|deny)\**\s*\(risk\s*([\d.]+)\)/i.exec(text);
  if (!match) return undefined;
  const riskScore = Number(match[2]);
  return Number.isFinite(riskScore) ? { verdict: match[1]!.toLowerCase() as "allow" | "review" | "deny", riskScore } : undefined;
}
