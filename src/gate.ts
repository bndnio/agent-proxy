/** The gate. Every request from an agent goes through runOperation, which checks permission before anything else. */
import { type Permissions, PERMISSIONS } from "../permissions";
import { type Access, type AppModule, type Caller, type Env, type Route, SafeError } from "./types";

const TIMEOUT_MS = 15_000;

/** Refuses unless permissions.ts says exactly true, under the operation's own area and level. */
export function inCode(app: AppModule, name: string, permissions: Permissions = PERMISSIONS): boolean {
	if (!Object.hasOwn(app.operations, name) || !Object.hasOwn(permissions, app.id)) return false;
	const own = permissions[app.id]!;
	const { area, level } = app.operations[name]!;
	if (own.enabled !== true || area === undefined || !Object.hasOwn(own.actions, area)) return false;
	const levels = own.actions[area]!;
	const switches = Object.hasOwn(levels, level) ? levels[level]! : {};
	return Object.hasOwn(switches, name) && switches[name] === true;
}

/** Why a connection can't use an operation: "code" is permissions.ts, the others are the owner's page. null means it can. */
export type Reason = "code" | "app" | "off";
export function whyNot(app: AppModule, name: string, access: Access, permissions: Permissions = PERMISSIONS): Reason | null {
	if (!inCode(app, name, permissions)) return "code";
	if (!access.apps.has(app.id)) return "app";
	if (!access.actions.has(`${app.id}/${name}`)) return "off";
	return null;
}

export async function runOperation(
	app: AppModule,
	name: string,
	args: unknown,
	env: Env,
	access: Access,
	permissions: Permissions = PERMISSIONS,
): Promise<unknown> {
	if (whyNot(app, name, access, permissions) !== null) {
		throw new Refused(`Refused: "${name}" is not allowed for ${app.title}. Only the owner can allow it.`);
	}
	const operation = app.operations[name]!;
	const input = operation.input.parse(args ?? {});
	const key = (env as unknown as Record<string, unknown>)[app.secret];
	if (typeof key !== "string" || !key.trim()) throw new SafeError(`The ${app.title} key has not been added in Cloudflare yet.`);
	const context = await app.prepare.run(caller(app, key.trim(), app.prepare.routes), permissions[app.id]!.settings);
	return operation.run(input, caller(app, key.trim(), operation.routes), context);
}

export class Refused extends SafeError {}

/** Sends requests with the app's key, and only to the routes given. No module ever holds the key. */
function caller(app: AppModule, key: string, allowed: readonly Route[]): Caller {
	return async (route, options = {}) => {
		if (!allowed.includes(route)) throw new Refused("Refused: the proxy does not allow this request.");
		if (route === "POST /graphql" && !app.readQueries?.includes(options.body?.query as string)) {
			throw new Refused("Refused: the proxy does not allow this request.");
		}
		const [method, template] = route.split(" ") as [string, string];
		const path = template.replace(/\{(\w+)(\*{0,2})\}/g, (_, name: string, kind: string) => fill(name, options.params?.[name], kind));
		const url = new URL(app.baseUrl + path);
		for (const [name, value] of Object.entries(options.query ?? {})) {
			if (value === undefined) continue;
			if (Array.isArray(value)) for (const item of value) url.searchParams.append(`${name}[]`, item);
			else url.searchParams.set(name, String(value));
		}

		let response: Response;
		try {
			response = await fetch(url, {
				method,
				headers: {
					Authorization: `Bearer ${key}`,
					Accept: "application/json",
					"User-Agent": "agent-proxy",
					...(options.body ? { "Content-Type": "application/json" } : {}),
				},
				body: options.body ? JSON.stringify(options.body) : undefined,
				redirect: "manual", // never carry the key to another address
				signal: AbortSignal.timeout(TIMEOUT_MS),
			});
		} catch {
			throw new SafeError(`${app.title} could not be reached.`);
		}
		if (!response.ok) throw new SafeError(await explain(app.title, response, key), response.status);
		if (response.status === 204) return null;
		try {
			return await response.json();
		} catch {
			throw new SafeError(`${app.title} sent an answer that could not be read.`);
		}
	};
}

/** Puts a value into an address in a way that can't change which address is called. */
function fill(name: string, value: string | undefined, kind: string): string {
	const wrong = () => new SafeError(`Invalid ${name.replaceAll("_", " ")}.`);
	if (value === undefined || value.length > 1000) throw wrong();
	if (kind === "") {
		if (!/^[A-Za-z0-9_-]{1,100}$/.test(value)) throw wrong();
		return value;
	}
	if (kind === "**" && value === "") return ""; // the top folder
	const parts = kind === "**" ? value.split("/") : [value];
	// "." and ".." would move to another address. Everything else is escaped.
	if (parts.some((part) => /^\.{0,2}$/.test(part) || /[\\\p{Cc}]/u.test(part))) throw wrong();
	return parts.map(encodeURIComponent).join("/");
}

async function explain(title: string, response: Response, key: string): Promise<string> {
	switch (response.status) {
		case 400:
			return `${title} did not accept that. It may still be in use, or not be in the right state for this.`;
		case 401:
			return `${title} did not accept the key. It may have been revoked or have expired.`;
		case 402:
		case 403:
			return `${title} does not allow this for the account or its plan.`;
		case 404:
			return `${title} could not find that.`;
		case 429:
			return `${title} is limiting requests. Try again in a minute.`;
		case 422: {
			// Say which field was wrong. This is the only error text from an app that is passed on.
			const body = (await response.json().catch(() => null)) as { errors?: Record<string, string[]> } | null;
			const details = Object.values(body?.errors ?? {}).flat().join(" ").replaceAll(key, "[removed]").slice(0, 500);
			return `${title} rejected the values. ${details}`.trim();
		}
		default:
			return `${title} answered with an error (${response.status}).`;
	}
}
