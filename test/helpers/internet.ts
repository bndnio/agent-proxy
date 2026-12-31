/** Stands in for GitHub and the services, and notes every request. The tests never contact the real ones. */
import { afterEach, beforeEach, vi } from "vitest";
import { OWNER_GITHUB_ID } from "../../src/owner";
import type { Env } from "../../src/env";

export const API = "https://app.solidtime.io/api/v1";
export const KEY = "test-solidtime-key";
export const KEYS = { SOLIDTIME_API_TOKEN: KEY } as unknown as Env;
export const ORG = "11111111-1111-4111-8111-111111111111";
export const MEMBER = "22222222-2222-4222-8222-222222222222";
export const ENTRY = "33333333-3333-4333-8333-333333333333";
export const PERIOD = { start: "2026-12-14T08:00:00Z", end: "2026-12-28T08:00:00Z" };

interface Call {
	method: string;
	url: URL;
	headers: Headers;
	body: string;
	redirect: string;
}
export const internet = {
	calls: [] as Call[],
	/** What it answers, by "METHOD address" without the query. Anything else gets an error. */
	answers: {} as Record<string, () => Response | Promise<Response>>,
	/** Who signs in at GitHub. */
	githubId: OWNER_GITHUB_ID,
	/** Requests to the services themselves, without the sign-ins. */
	toServices: () => internet.calls.filter(({ url }) => url.host === "app.solidtime.io" || url.href === "https://api.github.com/graphql"),
};

export function useFakeInternet() {
	beforeEach(() => {
		internet.calls = [];
		internet.githubId = OWNER_GITHUB_ID;
		internet.answers = {
			[`GET ${API}/users/me/memberships`]: () => Response.json({ data: [{ id: MEMBER, role: "owner", organization: { id: ORG, name: "Test Org", currency: "CAD" } }] }),
			[`GET ${API}/users/me`]: () => Response.json({ data: { timezone: "America/Vancouver" } }),
			"POST https://github.com/login/oauth/access_token": () => Response.json({ access_token: "gh-token" }),
			"GET https://api.github.com/user": () => Response.json({ id: internet.githubId, login: "someone" }),
		};
		vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
			const request = new Request(input as RequestInfo, init);
			const url = new URL(request.url);
			internet.calls.push({ method: request.method, url, headers: request.headers, body: await request.text(), redirect: request.redirect });
			const answer = internet.answers[`${request.method} ${url.origin}${url.pathname}`];
			return answer ? answer() : new Response("unexpected call", { status: 599 });
		});
	});
	afterEach(() => vi.unstubAllGlobals());
}
