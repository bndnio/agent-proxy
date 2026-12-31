/**
 * The owner's own commits: when, where and the message, never code. In the area "commits", for
 * the owner's account and for an organization.
 */
import { z } from "zod";
import { SafeError } from "../../shared/errors";
import type { Operation } from "../service";
import { ask, type Me, MESSAGE_LENGTH, timestamp } from "./shared";

const MAX_DAYS = 35;
const MAX_CALLS = 40; // Cloudflare's free plan allows 50 for one request
const AT_ONCE = 5;

const OWNERS = "[OWNER, COLLABORATOR, ORGANIZATION_MEMBER]";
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
							id
							history(first: 100, author: { id: $me }, since: $since, until: $until) {
								pageInfo { hasNextPage endCursor }
								nodes { oid authoredDate committedDate message author { user { id } } }
							}
						}
					}
				}
			}
		}
	}
}`;
const MORE_COMMITS = `query MoreCommits($tip: ID!, $me: ID!, $since: GitTimestamp!, $until: GitTimestamp!, $after: String) {
	node(id: $tip) {
		... on Commit {
			history(first: 100, after: $after, author: { id: $me }, since: $since, until: $until) {
				pageInfo { hasNextPage endCursor }
				nodes { oid authoredDate committedDate message author { user { id } } }
			}
		}
	}
}`;

/** The questions this file asks. The proxy sends no others. */
export const QUESTIONS = [REPOSITORIES, COMMITS, MORE_COMMITS];

export const myCommits: Record<string, Operation<Me>> = {
	list_my_commits: {
		level: "read",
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

			const period = { me: me.id, since: start, until: end };
			const found = new Map<string, Record<string, string>>();
			/** Branches with more commits than one answer holds. */
			const longer: { repository: string; branch: string; tip: string; after: string }[] = [];
			const keep = (repository: string, branch: string, tip: string, history: any) => {
				if (!history) {
					incomplete = true;
					return;
				}
				for (const commit of history.nodes) {
					// GitHub already filters by author. Checked again, so no one else's commits get out.
					if (commit?.author?.user?.id !== me.id || found.has(commit.oid)) continue;
					found.set(commit.oid, {
						repository,
						branch,
						authored_at: commit.authoredDate,
						committed_at: commit.committedDate,
						message: commit.message.slice(0, MESSAGE_LENGTH),
					});
				}
				if (history.pageInfo.hasNextPage) longer.push({ repository, branch, tip, after: history.pageInfo.endCursor });
			};

			const notRead: string[] = [];
			const read = async ({ id, nameWithOwner }: { id: string; nameWithOwner: string }) => {
				const tips = new Set<string>();
				for (let after: string | null = null; ; ) {
					const refs: any = (await question(COMMITS, { ...period, repository: id, after }))?.node?.refs;
					if (!refs) {
						notRead.push(nameWithOwner);
						return;
					}
					// Branches that point at the same commit have the same history, so one is enough.
					for (const ref of refs.nodes) {
						const tip = ref?.target?.id;
						if (ref?.target && !tip) continue; // points at something other than a commit
						if (tip && tips.has(tip)) continue;
						tips.add(tip);
						keep(nameWithOwner, ref?.name, tip, ref?.target?.history);
					}
					if (!refs.pageInfo.hasNextPage) return;
					after = refs.pageInfo.endCursor;
				}
			};
			for (let i = 0; i < repositories.length; i += AT_ONCE) await Promise.all(repositories.slice(i, i + AT_ONCE).map(read));

			// Every repository gets its turn before any long branch is read further, so one busy branch can't use up the requests.
			while (longer.length && calls < MAX_CALLS) {
				await Promise.all(
					longer.splice(0, AT_ONCE).map(async (part) => {
						const answer = await question(MORE_COMMITS, { ...period, tip: part.tip, after: part.after });
						if (answer) keep(part.repository, part.branch, part.tip, answer.node?.history);
						else longer.push(part);
					}),
				);
			}
			if (longer.length) incomplete = true;

			return {
				commits: [...found.values()].sort((a, b) => Date.parse(a.authored_at!) - Date.parse(b.authored_at!)),
				repositories_with_pushes: repositories.map((r) => r.nameWithOwner),
				incomplete: incomplete || notRead.length > 0,
				...(notRead.length ? { could_not_read: notRead } : {}),
			};
		},
	},
};
