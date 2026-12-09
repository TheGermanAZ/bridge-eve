import { Studio } from "./_components/studio";

/**
 * `?session=<id>` reopens a hub conversation. The chat rewrites this param with the browser's
 * own `History.prototype.replaceState` so Next's router never remounts a streaming turn.
 */
export default async function Page({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const raw = params.session;
  const sessionId = typeof raw === "string" && raw.length > 0 ? raw : undefined;
  return <Studio initialSessionId={sessionId} />;
}
