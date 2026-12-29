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

export type Route = `${"GET" | "POST" | "PUT" | "PATCH" | "DELETE"} /${string}`;

export interface CallOptions {
	/** Fills in a route: {id} takes letters, digits, - and _. {name*} takes any one part, {path**} takes several. */
	params?: Record<string, string>;
	query?: Record<string, string | number | boolean | readonly string[] | undefined>;
	body?: Record<string, unknown>;
}

/** Sends one request to the app. The key is added outside the module, which never sees it. */
export type Caller = (route: Route, options?: CallOptions) => Promise<any>;

/** What an operation does to the app. permissions.ts has the same groups. */
export const GROUPS = {
	read: "only looks",
	write: "adds or changes something",
	delete: "deletes or removes something, for good",
	share: "reaches other people, or makes a link that works without signing in",
	admin: "manages the account, the team, the settings or the plan",
} as const;
export type Group = keyof typeof GROUPS;

/** What the owner should know before allowing an operation. permissions.ts shows the same words in capitals. */
export const MARKS = {
	OTHERS: "shows or changes other people's work or details",
	PRIVATE: "shows or changes addresses, email, tax or bank details",
	CODE: "returns code",
	EMAILS: "sends someone an email",
	PUBLIC: "anyone with the link can see it",
	MONEY: "changes rates, amounts, invoices or billing",
	KEYS: "is about solidtime's own keys, this proxy's included",
	PERMANENT: "can't be undone",
} as const;
export type Mark = keyof typeof MARKS;

export interface Operation<Context> {
	/** Must match the group it is listed under in permissions.ts. A "read" can only use GET, or the app's `readQueries`. */
	group: Group;
	marks?: readonly Mark[];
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
