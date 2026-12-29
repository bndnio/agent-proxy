/** What every part of the solidtime app uses. */
import { z } from "zod";
import type { Caller, Group, Mark, Operation, Route } from "../../types";

export interface Me {
	organization: { id: string; name: string; currency: string };
	/** The owner's member ID. "Own time" always means this member. */
	memberId: string;
}
export type Operations = Record<string, Operation<Me>>;

export const id = z.uuid();
export const ids = z.array(id).min(1).max(50);
export const name = z.string().min(1).max(255);
export const timestamp = z
	.string()
	.regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/, "Use UTC like 2026-01-31T00:00:00Z")
	.describe("UTC, like 2026-01-31T00:00:00Z. Convert from the time zone in get_account.");
export const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-01-31");
export const page = z.number().int().min(1).max(1000).default(1);
export const archived = z.enum(["true", "false", "all"]).default("false");
export const rate = z.number().int().min(0).max(100_000_000).nullable().describe("Cents per hour, or null for none");

export const pick = (source: any, fields: readonly string[]) =>
	Object.fromEntries(fields.filter((field) => source?.[field] !== undefined).map((field) => [field, source[field]]));
/** Shows one thing, or a page of things, with only these fields. */
export const one = (fields: readonly string[]) => (answer: any) => pick(answer?.data, fields);
export const many = (fields: readonly string[]) => (answer: any) => ({
	items: (answer?.data ?? []).map((item: any) => pick(item, fields)),
	...(answer?.meta ? { meta: pick(answer.meta, ["current_page", "last_page", "total"]) } : {}),
});

/**
 * An operation that is one request. Each {thing} in the route comes from the input thing_id.
 * The rest of the input goes in the address for GET and DELETE, and in the body otherwise.
 */
export function simple(options: {
	group: Group;
	marks?: readonly Mark[];
	title: string;
	description: string;
	input?: z.ZodObject;
	route: Route;
	/** Values the agent can't choose. */
	fixed?: (me: Me) => Record<string, unknown>;
	show?: (answer: any, me: Me) => unknown;
}): Operation<Me> {
	const { route, fixed, show, input = z.object({}), ...rest } = options;
	const things = [...route.matchAll(/\{(\w+)\}/g)].map((match) => match[1]!).filter((thing) => thing !== "organization");
	return {
		...rest,
		input,
		routes: [route],
		run: async (args, call, me) => {
			const values = { ...args, ...fixed?.(me) };
			const params: Record<string, string> = { organization: me.organization.id };
			for (const thing of things) {
				params[thing] = values[`${thing}_id`];
				delete values[`${thing}_id`];
			}
			const answer = await call(route, { params, [/^(GET|DELETE) /.test(route) ? "query" : "body"]: values });
			return show ? show(answer, me) : { done: true };
		},
	};
}

/** Sends a request about the owner's organization. */
export const inOrganization = (call: Caller, me: Me) => (route: Route, more: Omit<NonNullable<Parameters<Caller>[1]>, "params"> & { params?: Record<string, string> } = {}) =>
	call(route, { ...more, params: { ...more.params, organization: me.organization.id } });
