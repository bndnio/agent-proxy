import type { z } from "zod";

export interface Env {
	OAUTH_KV: KVNamespace;
	REGISTER_LIMITER: RateLimit;
	GITHUB_CLIENT_ID?: string;
	GITHUB_CLIENT_SECRET?: string;
	// Each app's key is a Cloudflare secret too, under the name its module gives in `secret`.
}

/** What is stored, encrypted, with a sign-in. Never a token of any kind. */
export interface SignedIn {
	githubId: number;
}

export type Route = `${"GET" | "POST" | "PUT" | "PATCH"} /${string}`;

export interface CallOptions {
	params?: Record<string, string>;
	query?: Record<string, string | number | boolean | readonly string[] | undefined>;
	body?: Record<string, unknown>;
}

/** Sends one request to the app. The key is added outside the module, which never sees it. */
export type Caller = (route: Route, options?: CallOptions) => Promise<any>;

export interface Operation<Context> {
	/** Must match the part of permissions.ts it is listed in. A "read" can only use GET, or the app's `readQueries`. */
	kind: "read" | "change";
	title: string;
	description: string;
	input: z.ZodObject;
	/** The only addresses this operation may call. */
	routes: readonly Route[];
	run(args: any, call: Caller, context: Context): Promise<unknown>;
}

/** One app. Everything about it lives in its own file in src/apps. */
export interface AppModule<Context = any> {
	/** Short name: its section in permissions.ts, and the start of every tool name. */
	id: string;
	title: string;
	baseUrl: `https://${string}`;
	/** Name of the Cloudflare secret that holds this app's key. */
	secret: string;
	/**
	 * For apps whose reading goes through "POST /graphql": the exact questions that may be sent.
	 * The proxy refuses any other text on that route, so it can't be used to change anything.
	 */
	readQueries?: readonly string[];
	/** Runs before every operation, for example to find out whose account this is. */
	prepare: { routes: readonly Route[]; run(call: Caller, settings: Readonly<Record<string, string>>): Promise<Context> };
	operations: Record<string, Operation<Context>>;
}

/** An error whose message is safe to show to an agent. */
export class SafeError extends Error {
	constructor(
		message: string,
		readonly status?: number,
	) {
		super(message);
	}
}
