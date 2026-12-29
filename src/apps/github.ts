/**
 * GitHub, only for looking. list_my_commits shows the owner's own commits: when,
 * where and the message. The rest covers what else a token with read-only
 * Contents can see: files, code and other people's commits.
 *
 * A GitHub token covers one account or one organization, never both. So there are
 * two apps: `github` for the owner's own account, and `github_org` for one
 * organization. Which private repositories each can see is chosen in the token.
 */
import { z } from "zod";
import { type AppModule, type Caller, inAreas, type Mark, type Operation, type Route, SafeError } from "../types";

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

const myCommits: Record<string, Operation<Me>> = {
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

const REPO = "/repos/{owner}/{repo*}";
const repository = z
	.string()
	.regex(/^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/, "Use owner/name")
	.describe("owner/name, from list_repositories");
const version = z.string().min(1).max(250).describe("A branch, tag or commit");
const more = { page: z.number().int().min(1).max(1000).default(1) };
const PER_PAGE = 100;
const MAX_CODE = 200_000; // characters of code in one answer

const pick = (source: any, fields: readonly string[]) => Object.fromEntries(fields.filter((f) => source?.[f] != null).map((f) => [f, source[f]]));
const many = (fields: readonly string[]) => (answer: any) => ({
	items: (answer ?? []).map((item: any) => pick(item, fields)),
	...(answer?.length === PER_PAGE ? { more: "There may be more: ask for the next page." } : {}),
});
const commit = (c: any) => ({
	sha: c.sha,
	author: c.author?.login ?? c.commit?.author?.name,
	authored_at: c.commit?.author?.date,
	committed_at: c.commit?.committer?.date,
	message: c.commit?.message?.slice(0, MESSAGE_LENGTH),
});
const FILE = ["filename", "previous_filename", "status", "additions", "deletions"];
const fileNames = (list: any[] = []) => list.map((file) => pick(file, FILE));
/** The changed lines of each file, up to MAX_CODE in all. */
const code = (list: any[] = []) => {
	let left = MAX_CODE;
	return list.map((file) => {
		const patch: string = file.patch ?? "";
		const shown = patch.slice(0, left);
		left -= shown.length;
		return { ...pick(file, FILE), changes: shown, ...(shown.length < patch.length ? { cut_short: true } : {}), ...(file.patch ? {} : { note: "GitHub shows no lines for this file." }) };
	});
};

/** One question to GitHub about one repository. */
function look(options: {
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

const repositories: Record<string, Operation<Me>> = {
	list_repositories: {
		level: "read",
		title: "List repositories",
		description: "The repositories this token can see: name, description, whether private, and last push. Public ones are always included.",
		input: z.object(more),
		routes: ["GET /user/repos"],
		run: async (args, call) => many(["full_name", "description", "private", "archived", "default_branch", "language", "pushed_at"])(await call("GET /user/repos", { query: { ...args, per_page: PER_PAGE, sort: "pushed" } })),
	},
	get_repository: look({
		title: "Get one repository",
		description: "One repository's description, topics, license, size and dates.",
		route: `GET ${REPO}`,
		show: (r) => ({
			...pick(r, ["full_name", "description", "homepage", "private", "archived", "fork", "default_branch", "language", "topics", "size", "stargazers_count", "forks_count", "created_at", "pushed_at"]),
			license: r?.license?.name,
		}),
	}),
	list_languages: look({ title: "List languages", description: "Programming languages in a repository, with their size in bytes.", route: `GET ${REPO}/languages`, show: (answer) => answer }),
	list_branches: look({
		title: "List branches",
		description: "Branch names and the latest commit on each.",
		route: `GET ${REPO}/branches`,
		paged: true,
		show: (answer) => many(["name", "protected", "sha"])(answer.map((b: any) => ({ ...b, sha: b.commit?.sha }))),
	}),
	list_tags: look({
		title: "List tags",
		description: "Tag names and the commit each points at.",
		route: `GET ${REPO}/tags`,
		paged: true,
		show: (answer) => many(["name", "sha"])(answer.map((t: any) => ({ ...t, sha: t.commit?.sha }))),
	}),
	list_releases: look({
		title: "List releases",
		description: "Releases with their notes and dates. Files attached to them are named, not included.",
		route: `GET ${REPO}/releases`,
		paged: true,
		show: (answer) =>
			many(["name", "tag_name", "notes", "draft", "prerelease", "published_at", "files"])(
				answer.map((r: any) => ({ ...r, notes: r.body?.slice(0, 2000), files: r.assets?.map((a: any) => a.name) })),
			),
	}),
	list_dependencies: look({
		title: "List dependencies",
		description: "The packages a repository uses, with their versions.",
		route: `GET ${REPO}/dependency-graph/sbom`,
		show: (answer) => ({ items: (answer?.sbom?.packages ?? []).slice(0, 1000).map((p: any) => ({ name: p.name, version: p.versionInfo })), total: answer?.sbom?.packages?.length ?? 0 }),
	}),
};

const commits: Record<string, Operation<Me>> = {
	list_all_commits: look({
		marks: ["OTHERS"],
		title: "List everyone's commits",
		description: "Everyone's commits on one branch, newest first: author, times and message.",
		input: { sha: version.optional().describe("A branch, tag or commit to start from. Leave out for the main branch"), since: timestamp.optional(), until: timestamp.optional() },
		route: `GET ${REPO}/commits`,
		paged: true,
		show: (answer) => ({ ...many(["sha", "author", "authored_at", "committed_at", "message"])(answer.map(commit)) }),
	}),
	list_commit_files: look({
		marks: ["OTHERS"],
		title: "List the files in a commit",
		description: "One commit, anyone's: message, and which files it changed with the number of lines. Not the lines themselves.",
		input: { commit: version },
		route: `GET ${REPO}/commits/{commit*}`,
		params: ["commit"],
		show: (answer) => ({ ...commit(answer), files: fileNames(answer.files) }),
	}),
	read_commit: look({
		marks: ["OTHERS", "CODE"],
		title: "Read a commit's changes",
		description: "One commit, anyone's, with the lines of code it changed.",
		input: { commit: version },
		route: `GET ${REPO}/commits/{commit*}`,
		params: ["commit"],
		show: (answer) => ({ ...commit(answer), files: code(answer.files) }),
	}),
	compare_branches: look({
		marks: ["OTHERS"],
		title: "Compare two branches",
		description: "What one branch, tag or commit has that another doesn't: commits and file names, not code.",
		input: { base: version, head: version },
		route: `GET ${REPO}/compare/{base*}...{head*}`,
		params: ["base", "head"],
		show: (answer) => ({ ...pick(answer, ["status", "ahead_by", "behind_by", "total_commits"]), commits: (answer.commits ?? []).map(commit), files: fileNames(answer.files) }),
	}),
	read_comparison: look({
		marks: ["OTHERS", "CODE"],
		title: "Read the code changes between two branches",
		description: "The lines of code that differ between two branches, tags or commits.",
		input: { base: version, head: version },
		route: `GET ${REPO}/compare/{base*}...{head*}`,
		params: ["base", "head"],
		show: (answer) => ({ ...pick(answer, ["status", "ahead_by", "behind_by", "total_commits"]), files: code(answer.files) }),
	}),
};

const files: Record<string, Operation<Me>> = {
	list_files: look({
		title: "List files",
		description: "File and folder names in one folder, with sizes. Not what's in them.",
		input: { path: z.string().max(1000).default("").describe("A folder, or empty for the top"), ref: version.optional() },
		route: `GET ${REPO}/contents/{path**}`,
		params: ["path"],
		show: (answer) => {
			if (!Array.isArray(answer)) throw new SafeError("That is a file, not a folder.");
			return { items: answer.map((item: any) => pick(item, ["name", "path", "type", "size"])) };
		},
	}),
	read_file: look({
		marks: ["CODE"],
		title: "Read a file",
		description: "What's in one text file of up to 1 MB.",
		input: { path: z.string().min(1).max(1000), ref: version.optional() },
		route: `GET ${REPO}/contents/{path**}`,
		params: ["path"],
		show: (answer) => {
			if (answer?.type !== "file" || answer.encoding !== "base64") throw new SafeError("That isn't a file of up to 1 MB.");
			let text: string;
			try {
				text = new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(atob(answer.content.replace(/\s/g, "")), (c) => c.charCodeAt(0)));
			} catch {
				throw new SafeError("That isn't a text file.");
			}
			return { path: answer.path, size: answer.size, text: text.slice(0, MAX_CODE), ...(text.length > MAX_CODE ? { cut_short: true } : {}) };
		},
	}),
};

const people: Record<string, Operation<Me>> = {
	list_contributors: look({
		marks: ["OTHERS"],
		title: "List contributors",
		description: "Who has committed to a repository, and how often.",
		route: `GET ${REPO}/contributors`,
		paged: true,
		show: many(["login", "contributions"]),
	}),
	list_collaborators: look({
		marks: ["OTHERS"],
		title: "List collaborators",
		description: "Who has access to a repository, and in which role.",
		route: `GET ${REPO}/collaborators`,
		paged: true,
		show: many(["login", "role_name"]),
	}),
	list_activity: look({
		marks: ["OTHERS"],
		title: "List pushes",
		description: "Who pushed, merged or deleted a branch, and when, newest first. Up to 100.",
		input: { ref: version.optional().describe("One branch only") },
		route: `GET ${REPO}/activity`,
		show: (answer) => ({ items: (answer ?? []).map((a: any) => ({ who: a.actor?.login, what: a.activity_type, when: a.timestamp, branch: a.ref?.replace("refs/heads/", ""), after: a.after })) }),
	}),
	list_commit_comments: look({
		marks: ["OTHERS"],
		title: "List comments on commits",
		description: "Comments people left on commits. Comments on pull requests aren't included.",
		route: `GET ${REPO}/comments`,
		paged: true,
		show: (answer) => many(["who", "when", "commit_id", "path", "text"])(answer.map((c: any) => ({ ...c, who: c.user?.login, when: c.created_at, text: c.body?.slice(0, 2000) }))),
	}),
};

const gitHub = (id: string, title: string, secret: string, areas: Parameters<typeof inAreas<Me>>[0]): AppModule<Me> => ({
	id,
	title,
	baseUrl: "https://api.github.com",
	secret,
	// GitHub's query address takes POST even for reading. The proxy sends these exact questions there and no others.
	readQueries: [WHO, REPOSITORIES, COMMITS, MORE_COMMITS],
	prepare: {
		routes: ["POST /graphql"],
		run: async (call) => {
			const id = (await ask(call, WHO))?.viewer?.id;
			if (typeof id !== "string") throw new SafeError("GitHub did not say whose token this is.");
			return { id };
		},
	},
	...inAreas(areas),
});

export const github = gitHub("github", "GitHub", "GITHUB_COMMITS_TOKEN", {
	commits: { title: "Commits", operations: { ...myCommits, ...commits } },
	repositories: { title: "Repositories", operations: repositories },
	files: { title: "Files and code", operations: files },
	people: { title: "People", operations: people },
});
export const githubOrg = gitHub("github_org", "GitHub organization", "GITHUB_ORG_COMMITS_TOKEN", {
	commits: { title: "Commits", operations: myCommits },
});
