/** What a service is: the shape that every folder here follows. */
import type { z } from "zod";

export type Route = `${"GET" | "POST" | "PUT" | "PATCH" | "DELETE"} /${string}`;

export interface CallOptions {
	/** Fills in a route: {id} takes letters, digits, - and _. {name*} takes any one part, {path**} takes several. */
	params?: Record<string, string>;
	query?: Record<string, string | number | boolean | readonly string[] | undefined>;
	body?: Record<string, unknown>;
}

/** Sends one request to the service. The gate adds the key, so the code here never sees it. */
export type Caller = (route: Route, options?: CallOptions) => Promise<any>;

/** What an operation does to the service. Reading is the least, and each of the others is allowed on its own. */
export const LEVELS = {
	read: "only looks",
	write: "adds or changes something",
	delete: "deletes or removes something, for good",
	share: "reaches other people, or makes a link that works without signing in",
	admin: "manages the account, the team, the settings or the plan",
} as const;
export type Level = keyof typeof LEVELS;

/** What the owner should know before allowing an operation. Each service's permissions.ts shows the same words in capitals. */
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
	/** What it's about, such as time or invoices. Set by inAreas. The service's permissions.ts has the same areas and levels. */
	area?: string;
	/** A "read" can only use GET, or the service's `readQueries`. */
	level: Level;
	marks?: readonly Mark[];
	title: string;
	description: string;
	input: z.ZodObject;
	/** The only addresses this operation may call. */
	routes: readonly Route[];
	run(args: any, call: Caller, context: Context): Promise<unknown>;
}

/** The switches for one area. Each level is allowed on its own: write doesn't include read. */
export type AreaPermissions = Partial<Record<Level, Record<string, boolean>>>;
/** What a permissions.ts holds. */
export interface Permissions {
	enabled: boolean;
	actions: Record<string, AreaPermissions>;
	settings: Record<string, string>;
}

/** One service. Everything about it lives in its own folder. */
export interface Service<Context = any> {
	/** Short name: its folder, and the start of every tool name. */
	id: string;
	title: string;
	baseUrl: `https://${string}`;
	/** Name of the Cloudflare secret that holds this service's key. */
	secret: string;
	/** Its own permissions.ts. The gate goes by this. */
	permissions: Permissions;
	/**
	 * For services whose reading goes through "POST /graphql": the exact questions that may be sent.
	 * The proxy refuses any other text on that route, so it can't be used to change anything.
	 */
	readQueries?: readonly string[];
	/** Runs before every operation, for example to find out whose account this is. */
	prepare: { routes: readonly Route[]; run(call: Caller, settings: Readonly<Record<string, string>>): Promise<Context> };
	/** The areas its operations are in, with a title for each. */
	areas: Record<string, string>;
	operations: Record<string, Operation<Context>>;
}

/** Puts operations in areas. An operation's name must be the only one in the whole service. */
export function inAreas<Context>(areas: Record<string, { title: string; operations: Record<string, Operation<Context>> }>) {
	const operations: Record<string, Operation<Context>> = {};
	for (const [area, { operations: own }] of Object.entries(areas)) {
		for (const [name, operation] of Object.entries(own)) {
			if (Object.hasOwn(operations, name)) throw new Error(`Two operations are called ${name}.`);
			operations[name] = { ...operation, area };
		}
	}
	return { areas: Object.fromEntries(Object.entries(areas).map(([area, { title }]) => [area, title])), operations };
}

