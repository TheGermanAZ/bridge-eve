import { timingSafeEqual } from "node:crypto";
import { extractBearerToken, withAuthChallenges, type AuthFn } from "eve/channels/auth";

/**
 * Demo route auth for the hub's browser and API callers: `Authorization: Bearer
 * <BRIDGE_DEMO_TOKEN>`. Off unless `BRIDGE_DEMO_TOKEN` is set, in which case requests without it
 * skip to the next strategy. Each demo caller is a `user` principal, named by the optional
 * `x-bridge-demo-user` header, so sessions and A2A contexts stay separate per name.
 *
 * A shared token is a demo credential, not real auth: replace it with your identity provider
 * before real users reach the hub.
 */
export const demoAuth: AuthFn<Request> = withAuthChallenges(
  (request: Request) => {
    const expected = process.env.BRIDGE_DEMO_TOKEN;
    if (!expected) return null;
    const presented = extractBearerToken(request.headers.get("authorization"));
    if (!presented || !constantTimeEquals(presented, expected)) return null;
    const user = sanitizeUser(request.headers.get("x-bridge-demo-user"));
    return {
      attributes: { role: "demo", displayName: user },
      authenticator: "bridge-demo",
      issuer: "bridge-eve",
      principalId: `demo:${user}`,
      principalType: "user",
    };
  },
  [{ scheme: "Bearer" }],
);

function constantTimeEquals(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

function sanitizeUser(value: string | null): string {
  const cleaned = (value ?? "").toLowerCase().replace(/[^a-z0-9._-]+/g, "-").slice(0, 64);
  return cleaned.replace(/^-+|-+$/g, "") || "visitor";
}
