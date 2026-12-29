/**
 * GitHub, for the owner's own commits: when, where and the message. No code, no
 * file names, and no one else's commits.
 *
 * A GitHub token covers one account or one organization, never both. So this
 * module is used twice: `github` for the owner's own account, and `github_org`
 * for one organization. Which repositories each can see is chosen in the token.
 */
import { z } from "zod";
import { type AppModule, type Caller, type Operation, SafeError } from "../types";

const MAX_DAYS = 35;
const MAX_CALLS = 40; // Cloudflare's free plan allows 50 for one request
const AT_ONCE = 5;
const MESSAGE_LENGTH = 500;

const OWNERS = "[OWNER, COLLABORATOR, ORGANIZATION_MEMBER]";
const WHO = "query Who { viewer { id } }";
const REPOSITORIES = `query Repositories($after: String) {
	viewer {
		repositories(first: 100, after: $after, affiliations: ${OWNERS}, ownerAffiliations: ${OWNERS}, orderBy: { field: PUSHED_AT, direction: DESC }) {
			pageInfo { hasNextPage endCursor }
			nodes { id nameWithOwner pushedAt }
		}
	}
}`;
const COMMITS = `query Commits($repository: ID!, $me: ID!, $since: GitTimestamp!, $until: GitTimestamp!, $after: String) {
	node(id: $repository) {
		... on Repository {
			refs(refPrefix: "refs/heads/", first: 50, after: $after) {
				pageInfo { hasNextPage endCursor }
				nodes {
					name
					target {
						... on Commit {
							history(first: 100, author: { id: $me }, since: $since, until: $until) {
								pageInfo { hasNextPage }
								nodes { oid authoredDate committedDate message author { user { id } } }
							}
						}
					}
				}
			}
		}
	}
}`;

interface Me {
	id: string;
}

async function ask(call: Caller, query: string, variables: Record<string, unknown> = {}): Promise<any> {
	const { data, errors } = await call("POST /graphql", { body: { query, variables } });
	if (errors?.length && !data) throw new SafeError("GitHub could not answer that.");
	return data;
}

const timestamp = z
	.string()
	.regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/, "Use UTC like 2026-01-31T00:00:00Z")
	.describe("UTC, like 2026-01-31T00:00:00Z");

const operations: Record<string, Operation<Me>> = {
	list_my_commits: {
		kind: "read",
		title: "List the owner's commits",
		description: `The owner's own commits in a period of up to ${MAX_DAYS} days, oldest first, with repository, branch, times and message. The period goes by commit date, which a rebase changes; authored_at is when the work was first committed. Includes branches that aren't merged. Leaves out branches that were deleted, and commits made with an email address that isn't linked to the owner's GitHub account. If incomplete is true, some commits may be missing: ask for a shorter period.`,
		input: z
			.object({ start: timestamp, end: timestamp })
			.refine(({ start, end }) => {
				const days = (Date.parse(end) - Date.parse(start)) / 86_400_000;
				return days > 0 && days <= MAX_DAYS;
			}, `Choose a period of up to ${MAX_DAYS} days, with the start first.`),
		routes: ["POST /graphql"],
		run: async ({ start, end }: { start: string; end: string }, call, me) => {
			let calls = 0;
			let incomplete = false;
			const question = async (query: string, variables: Record<string, unknown>) => {
				if (calls >= MAX_CALLS) return null;
				calls++;
				return ask(call, query, variables);
			};

			// Only repositories that were pushed to since the start can hold commits from the period.
			const repositories: { id: string; nameWithOwner: string }[] = [];
			for (let after: string | null = null; ; ) {
				const page: any = (await question(REPOSITORIES, { after }))?.viewer?.repositories;
				if (!page) throw new SafeError("GitHub did not list any repositories for this token.");
				const recent = page.nodes.filter((r: any) => r?.pushedAt && Date.parse(r.pushedAt) >= Date.parse(start));
				repositories.push(...recent);
				if (!page.pageInfo.hasNextPage || recent.length === 0) break;
				after = page.pageInfo.endCursor;
			}

			const found = new Map<string, Record<string, string>>();
			const notRead: string[] = [];
			const read = async ({ id, nameWithOwner }: { id: string; nameWithOwner: string }) => {
				for (let after: string | null = null; ; ) {
					const refs: any = (await question(COMMITS, { repository: id, me: me.id, since: start, until: end, after }))?.node?.refs;
					if (!refs) {
						notRead.push(nameWithOwner);
						return;
					}
					for (const ref of refs.nodes) {
						const history = ref?.target?.history;
						if (!history) continue;
						if (history.pageInfo.hasNextPage) incomplete = true;
						for (const commit of history.nodes) {
							// GitHub already filters by author. Checked again, so no one else's commits get out.
							if (commit?.author?.user?.id !== me.id || found.has(commit.oid)) continue;
							found.set(commit.oid, {
								repository: nameWithOwner,
								branch: ref.name,
								authored_at: commit.authoredDate,
								committed_at: commit.committedDate,
								message: commit.message.slice(0, MESSAGE_LENGTH),
							});
						}
					}
					if (!refs.pageInfo.hasNextPage) return;
					after = refs.pageInfo.endCursor;
				}
			};
			for (let i = 0; i < repositories.length; i += AT_ONCE) await Promise.all(repositories.slice(i, i + AT_ONCE).map(read));

			return {
				commits: [...found.values()].sort((a, b) => Date.parse(a.authored_at!) - Date.parse(b.authored_at!)),
				repositories_with_pushes: repositories.map((r) => r.nameWithOwner),
				incomplete: incomplete || notRead.length > 0,
				...(notRead.length ? { could_not_read: notRead } : {}),
			};
		},
	},
};

const commitsFrom = (id: string, title: string, secret: string): AppModule<Me> => ({
	id,
	title,
	baseUrl: "https://api.github.com",
	secret,
	// GitHub's query address takes POST even for reading. The proxy sends these exact questions and no others.
	readQueries: [WHO, REPOSITORIES, COMMITS],
	prepare: {
		routes: ["POST /graphql"],
		run: async (call) => {
			const id = (await ask(call, WHO))?.viewer?.id;
			if (typeof id !== "string") throw new SafeError("GitHub did not say whose token this is.");
			return { id };
		},
	},
	operations,
});

export const github = commitsFrom("github", "GitHub", "GITHUB_COMMITS_TOKEN");
export const githubOrg = commitsFrom("github_org", "GitHub organization", "GITHUB_ORG_COMMITS_TOKEN");
