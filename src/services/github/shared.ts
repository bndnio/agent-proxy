/** What every part of GitHub uses. */
import { z } from "zod";
import { SafeError } from "../../shared/errors";
import type { Caller, Mark, Operation, Route } from "../service";

export const MESSAGE_LENGTH = 500;

export interface Me {
	id: string;
}
export type Operations = Record<string, Operation<Me>>;

export async function ask(call: Caller, query: string, variables: Record<string, unknown> = {}): Promise<any> {
	const { data, errors } = await call("POST /graphql", { body: { query, variables } });
	if (errors?.length && !data) throw new SafeError("GitHub could not answer that.");
	return data;
}

export const timestamp = z
	.string()
	.regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/, "Use UTC like 2026-01-31T00:00:00Z")
	.describe("UTC, like 2026-01-31T00:00:00Z");

export const REPO = "/repos/{owner}/{repo*}";
const repository = z
	.string()
	.regex(/^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/, "Use owner/name")
	.describe("owner/name, from list_repositories");
export const version = z.string().min(1).max(250).describe("A branch, tag or commit");
export const more = { page: z.number().int().min(1).max(1000).default(1) };
export const PER_PAGE = 100;

export const pick = (source: any, fields: readonly string[]) => Object.fromEntries(fields.filter((f) => source?.[f] != null).map((f) => [f, source[f]]));
export const many = (fields: readonly string[]) => (answer: any) => ({
	items: (answer ?? []).map((item: any) => pick(item, fields)),
	...(answer?.length === PER_PAGE ? { more: "There may be more: ask for the next page." } : {}),
});

/** One question to GitHub about one repository. */
export function look(options: {
	title: string;
	description: string;
	marks?: readonly Mark[];
	input?: Record<string, z.ZodType>;
	route: Route;
	/** Which inputs fill in the address. The others go behind it. */
	params?: readonly string[];
	paged?: boolean;
	show: (answer: any, args: any) => unknown;
}): Operation<Me> {
	const { input = {}, route, params = [], paged, show, ...rest } = options;
	return {
		...rest,
		level: "read",
		input: z.object({ repository, ...input, ...(paged ? more : {}) }),
		routes: [route],
		run: async ({ repository, ...args }, call) => {
			const [owner, repo] = repository.split("/");
			const inAddress: Record<string, string> = { owner, repo };
			const query = { ...args, ...(paged ? { per_page: PER_PAGE } : {}) };
			for (const name of params) {
				inAddress[name] = args[name];
				delete query[name];
			}
			return show(await call(route, { params: inAddress, query }), args);
		},
	};
}
