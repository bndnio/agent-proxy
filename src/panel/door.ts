/**
 * The first lock on the owner's page: Cloudflare Access. It asks who you are before a request gets here,
 * and adds a signed note. This checks the note itself, so the page stays closed if Access is ever off.
 * Agents' keys and sign-ins mean nothing here.
 */
import type { Env } from "../types";
import { fromBase64Url } from "../webauthn";

type Settings = Required<Pick<Env, "PANEL_HOST" | "PANEL_EMAIL" | "ACCESS_TEAM" | "ACCESS_AUD">>;

/** The page's settings, or null while any is missing. */
export function panelSettings(env: Env): Settings | null {
	const [PANEL_HOST, PANEL_EMAIL, ACCESS_TEAM, ACCESS_AUD] = [env.PANEL_HOST, env.PANEL_EMAIL, env.ACCESS_TEAM, env.ACCESS_AUD].map((v) => v?.trim().toLowerCase() ?? "");
	if (!PANEL_HOST || !PANEL_EMAIL?.includes("@") || !/^[a-z0-9-]+\.cloudflareaccess\.com$/.test(ACCESS_TEAM ?? "") || !ACCESS_AUD) return null;
	return { PANEL_HOST, PANEL_EMAIL, ACCESS_TEAM: ACCESS_TEAM!, ACCESS_AUD };
}

let keys: { team: string; at: number; byId: Map<string, JsonWebKey> } | undefined;
async function signingKey(team: string, id: string): Promise<JsonWebKey | undefined> {
	const fresh = keys?.team === team && Date.now() - keys.at < 60 * 60_000;
	// An unknown ID can mean that Cloudflare changed its keys. Ask again, but at most every ten seconds.
	if (!fresh || (!keys!.byId.has(id) && Date.now() - keys!.at > 10_000)) {
		const answer = await fetch(`https://${team}/cdn-cgi/access/certs`, { redirect: "manual", signal: AbortSignal.timeout(10_000) });
		if (!answer.ok) return undefined;
		const body = (await answer.json()) as { keys?: (JsonWebKey & { kid?: string })[] };
		keys = { team, at: Date.now(), byId: new Map((body.keys ?? []).filter((key) => key.kid).map((key) => [key.kid!, key])) };
	}
	return keys!.byId.get(id);
}

/** True only for the owner, signed in through Access for this very page. */
export async function isAtTheDoor(request: Request, settings: Settings): Promise<boolean> {
	try {
		const parts = (request.headers.get("Cf-Access-Jwt-Assertion") ?? "").split(".");
		if (parts.length !== 3) return false;
		const read = (part: string) => JSON.parse(new TextDecoder().decode(fromBase64Url(part)));
		const header = read(parts[0]!);
		if (header.alg !== "RS256" || typeof header.kid !== "string") return false;
		const jwk = await signingKey(settings.ACCESS_TEAM, header.kid);
		if (!jwk) return false;
		const rsa = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
		const key = await crypto.subtle.importKey("jwk", { kty: "RSA", n: jwk.n, e: jwk.e }, rsa, false, ["verify"]);
		if (!(await crypto.subtle.verify(rsa, key, fromBase64Url(parts[2]!), new TextEncoder().encode(`${parts[0]}.${parts[1]}`)))) return false;

		const claims = read(parts[1]!);
		const now = Date.now() / 1000;
		return (
			claims.iss === `https://${settings.ACCESS_TEAM}` &&
			[claims.aud].flat().includes(settings.ACCESS_AUD) &&
			claims.type === "app" &&
			typeof claims.exp === "number" && claims.exp > now &&
			(claims.nbf === undefined || claims.nbf <= now + 60) &&
			// Access's tokens for machines have no email, so they never fit.
			typeof claims.email === "string" && claims.email.toLowerCase() === settings.PANEL_EMAIL
		);
	} catch {
		return false;
	}
}
