/**
 * The owner's page, under /panel. It has its own sign-in, and never looks at an agent's key or token.
 * Agents' addresses never look at this page's session, and the browser only sends it to /panel.
 */
import { signOut } from "../agents/sign-in";
import type { Env } from "../env";
import { allowedInCode } from "../gate/permission";
import { SERVICES } from "../services";
import { LEVELS, MARKS } from "../services/service";
import { fromBase64Url, hash, random } from "../shared/crypto";
import { SafeError } from "../shared/errors";
import { type Answer, type Change, store } from "../store";
import html from "./page.html";
import { askToSignIn, endSession, finishSignIn, isPanelReturn, isSignedIn, startSignIn } from "./sign-in";
import type { NewPasskey, Proof } from "./webauthn";

const SECURITY = {
	"Cache-Control": "no-store",
	"Referrer-Policy": "same-origin",
	"X-Content-Type-Options": "nosniff",
	"X-Frame-Options": "DENY",
	"Strict-Transport-Security": "max-age=31536000",
	"Cross-Origin-Opener-Policy": "same-origin",
	"Cross-Origin-Resource-Policy": "same-origin",
	"X-Robots-Tag": "noindex",
};
const json = (value: unknown, status = 200) => Response.json(value, { status, headers: SECURITY });
const problem = (message: string, status: number) => json({ message }, status);

export const isPanel = (url: URL) => url.pathname === "/panel" || url.pathname.startsWith("/panel/") || isPanelReturn(url);

export async function panel(request: Request, env: Env): Promise<Response> {
	const url = new URL(request.url);
	const { origin, host } = url;
	if (isPanelReturn(url)) return finishSignIn(request, env);
	const route = `${request.method} ${url.pathname.replace(/^\/panel\/$/, "/panel")}`;
	try {
		if (route === "POST /panel/sign-in") return await startSignIn(request, env);
		if (!(await isSignedIn(request, env))) return route === "GET /panel" ? askToSignIn() : problem("Your sign-in has ended. Load the page again.", 401);
		if (route === "GET /panel") return page();
		if (route === "GET /panel/api/state") return json({ ...(await store(env).state()), catalog: catalog(env), levels: LEVELS, marks: MARKS, setupCode: (env.PANEL_SETUP_CODE?.trim().length ?? 0) > 0 });
		if (route === "GET /panel/api/activity") {
			const before = Number(url.searchParams.get("before"));
			return json(await store(env).activity({
				connection: url.searchParams.get("connection") ?? undefined,
				kind: url.searchParams.get("kind") ?? undefined,
				before: Number.isSafeInteger(before) && before > 0 ? before : undefined,
			}));
		}
		if (request.method !== "POST") return problem("Not found", 404);

		// Only this page itself may ask for a change, never another site in the same browser.
		if (request.headers.get("Origin") !== origin || !request.headers.get("Content-Type")?.startsWith("application/json")) return problem("Refused", 403);
		const text = await request.text();
		if (text.length > 100_000) return problem("That is too long.", 413);
		const body = JSON.parse(text) as Record<string, any>;
		const here = { origin, host };
		switch (url.pathname) {
			case "/panel/api/prepare":
				return send(await store(env).prepare(body.change as Change));
			case "/panel/api/change": {
				const change = body.change as Change;
				const answer = await store(env).apply(change, (body.proof ?? null) as (Proof & { challenge: string }) | null, here);
				// The connection is already refused. This also ends the sign-in itself, so Claude shows as signed out.
				if (answer.ok && change.type === "revoke") await signOut(env, change.id).catch(() => console.error("sign-out failed"));
				return send(answer);
			}
			case "/panel/api/passkey/start":
				return send(await store(env).startPasskey(await setupCode(body.code, env)));
			case "/panel/api/passkey/finish":
				return send(await store(env).finishPasskey(await setupCode(body.code, env), body.challenge, body.made as NewPasskey, here));
			case "/panel/api/sign-out":
				return Response.json({}, { headers: { ...SECURITY, "Set-Cookie": await endSession(request, env) } });
			default:
				return problem("Not found", 404);
		}
	} catch (error) {
		if (error instanceof SafeError) return problem(error.message, error.status ?? 400);
		if (error instanceof SyntaxError) return problem("That can't be read.", 400);
		console.error("panel failed");
		return problem("Something went wrong. Nothing was changed.", 500);
	}
}

const send = (answer: Answer<unknown>) => (answer.ok ? json(answer.value) : problem(answer.message, answer.status));

/** Checks the setup code and returns its fingerprint. */
async function setupCode(given: unknown, env: Env): Promise<string> {
	if (!(await env.REGISTER_LIMITER.limit({ key: "setup-code" })).success) throw new SafeError("Too many tries. Wait a minute.", 429);
	const real = env.PANEL_SETUP_CODE?.trim() ?? "";
	if (real.length < 20) throw new SafeError(real ? "The setup code in Cloudflare is too short. Use at least 20 characters." : "There is no setup code in Cloudflare.", 403);
	const [a, b] = await Promise.all([hash(typeof given === "string" ? given.trim() : ""), hash(real)]);
	if (!crypto.subtle.timingSafeEqual(fromBase64Url(a), fromBase64Url(b))) throw new SafeError("That isn't the setup code.", 403);
	return b;
}

/** Every action there is, and whether the code allows it. */
const catalog = (env: Env) =>
	SERVICES.map((service) => ({
		id: service.id,
		title: service.title,
		ready: typeof (env as unknown as Record<string, unknown>)[service.secret] === "string",
		areas: Object.entries(service.areas).map(([id, title]) => ({
			id,
			title,
			actions: Object.entries(service.operations)
				.filter(([, operation]) => operation.area === id)
				.map(([name, { title, level, marks = [] }]) => ({ id: `${service.id}/${name}`, title, level, marks, allowed: allowedInCode(service, name) })),
		})),
	}));

function page(): Response {
	const nonce = random(16);
	return new Response(html.replaceAll("__NONCE__", nonce), {
		headers: {
			...SECURITY,
			"Content-Type": "text/html; charset=utf-8",
			"Content-Security-Policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'`,
			"Permissions-Policy": "publickey-credentials-get=(self), publickey-credentials-create=(self), clipboard-write=(self)",
		},
	});
}
