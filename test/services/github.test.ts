import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../../src/env";
import { github } from "../../src/services/github";
import { githubOrg } from "../../src/services/github_org";
import type { Service } from "../../src/services/service";
import { internet, useFakeInternet } from "../helpers/internet";
import { allowing, allowingEverything, run } from "../helpers/permissions";

useFakeInternet();

describe("GitHub commits", () => {
	const ME = "U_me";
	const WEEK = { start: "2026-12-14T08:00:00Z", end: "2026-12-21T08:00:00Z" };
	const TOKENS = { GITHUB_COMMITS_TOKEN: "test-github-token" } as unknown as Env;
	const own = allowing(github, "list_my_commits"), organization = allowing(githubOrg, "list_my_commits");
	const done = { hasNextPage: false, endCursor: null };
	const repo = (name: string, pushedAt: string | null = "2026-12-20T00:00:00Z") => ({ id: `R_${name}`, nameWithOwner: `example/${name}`, pushedAt });
	const commit = (oid: string, authoredDate: string, user: string | null = ME) => ({
		oid, authoredDate, committedDate: authoredDate, message: `work ${oid}`, author: { user: user && { id: user } },
	});
	const branch = (name: string, nodes: unknown[], next: string | null = null) => ({
		name, target: { id: `tip-${name}`, history: { pageInfo: { hasNextPage: next !== null, endCursor: next }, nodes } },
	});

	/** Answers like GitHub: by which question was asked. */
	function gitHubAnswers(pages: unknown[][], branches: (repository: string, after: string | null) => unknown, further: (tip: string, after: string) => unknown = () => null) {
		vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
			const request = new Request(input as RequestInfo, init);
			const body = await request.text();
			internet.calls.push({ method: request.method, url: new URL(request.url), headers: request.headers, body, redirect: request.redirect });
			const { query, variables } = JSON.parse(body);
			if (query.startsWith("query Who")) return Response.json({ data: { viewer: { id: ME } } });
			if (query.startsWith("query Repositories")) {
				const page = Number(variables.after ?? 0);
				const pageInfo = page + 1 < pages.length ? { hasNextPage: true, endCursor: String(page + 1) } : done;
				return Response.json({ data: { viewer: { repositories: { pageInfo, nodes: pages[page] } } } });
			}
			if (query.startsWith("query MoreCommits")) return Response.json({ data: { node: further(variables.tip, variables.after) } });
			return Response.json({ data: { node: branches(variables.repository, variables.after) } });
		});
	}
	const list = (args: unknown = WEEK, service: Service = own, keys = TOKENS) => run(service, "list_my_commits", args, keys);

	it("returns only the owner's commits, once each, from every branch and repository", async () => {
		gitHubAnswers([[repo("one"), repo("two")], [repo("old", "2026-11-01T00:00:00Z"), repo("empty", null)]], (repository) => ({
			refs: {
				pageInfo: done,
				nodes:
					repository === "R_one"
						? [branch("main", [commit("a", "2026-12-16T10:00:00Z")]), branch("draft", [commit("a", "2026-12-16T10:00:00Z"), commit("b", "2026-12-15T10:00:00Z")])]
						: [branch("main", [commit("c", "2026-12-17T10:00:00Z"), commit("d", "2026-12-17T11:00:00Z", "U_other"), commit("e", "2026-12-17T12:00:00Z", null)]), { name: "odd", target: {} }],
			},
		}));
		expect(await list()).toEqual({
			commits: [
				{ repository: "example/one", branch: "draft", authored_at: "2026-12-15T10:00:00Z", committed_at: "2026-12-15T10:00:00Z", message: "work b" },
				{ repository: "example/one", branch: "main", authored_at: "2026-12-16T10:00:00Z", committed_at: "2026-12-16T10:00:00Z", message: "work a" },
				{ repository: "example/two", branch: "main", authored_at: "2026-12-17T10:00:00Z", committed_at: "2026-12-17T10:00:00Z", message: "work c" },
			],
			repositories_with_pushes: ["example/one", "example/two"],
			incomplete: false,
		});
		const asked = JSON.parse(internet.calls.at(-1)!.body).variables;
		expect(asked).toMatchObject({ me: ME, since: WEEK.start, until: WEEK.end });
		expect(internet.calls.every((c) => c.url.href === "https://api.github.com/graphql" && c.headers.get("Authorization") === "Bearer test-github-token")).toBe(true);
		expect(internet.calls.every((c) => c.headers.get("User-Agent") === "agent-proxy")).toBe(true);
	});

	it("reads every page of branches", async () => {
		gitHubAnswers([[repo("one")]], (_, after) => ({
			refs: after
				? { pageInfo: done, nodes: [branch("z", [commit("b", "2026-12-16T10:00:00Z")])] }
				: { pageInfo: { hasNextPage: true, endCursor: "next" }, nodes: [branch("a", [commit("a", "2026-12-15T10:00:00Z")])] },
		}));
		expect((await list()).commits).toHaveLength(2);
	});

	it("reads a busy branch to the end, and branches with the same tip once", async () => {
		const many = (from: number, count: number) => Array.from({ length: count }, (_, i) => commit(`c${from + i}`, "2026-12-15T10:00:00Z"));
		gitHubAnswers(
			[[repo("one")]],
			() => ({ refs: { pageInfo: done, nodes: [branch("main", many(0, 100), "p2"), { ...branch("main", many(0, 100), "p2"), name: "same" }] } }),
			(tip, after) => {
				expect(tip).toBe("tip-main");
				return after === "p2"
					? { history: { pageInfo: { hasNextPage: true, endCursor: "p3" }, nodes: [...many(100, 99), commit("x", "2026-12-15T10:00:00Z", "U_other")] } }
					: { history: { pageInfo: done, nodes: many(199, 20) } };
			},
		);
		const result = await list();
		expect(result.commits).toHaveLength(219);
		expect(result.incomplete).toBe(false);
		expect(internet.calls).toHaveLength(5); // who, repositories, branches, two further pages
		expect(JSON.parse(internet.calls.at(-1)!.body).variables).toMatchObject({ me: ME, since: WEEK.start, until: WEEK.end });
	});

	it("reads every repository before it reads a busy branch further, and says so when it stops", async () => {
		gitHubAnswers(
			[Array.from({ length: 20 }, (_, i) => repo(`r${i}`))],
			(repository) => ({ refs: { pageInfo: done, nodes: [branch(`main-${repository}`, [commit(repository, "2026-12-15T10:00:00Z")], "p2")] } }),
			(tip, after) => ({ history: { pageInfo: { hasNextPage: true, endCursor: `${after}+` }, nodes: [commit(`${tip}${after}`, "2026-12-15T10:00:00Z")] } }),
		);
		const result = await list();
		expect(result.incomplete).toBe(true);
		expect(result.could_not_read).toBeUndefined();
		expect(new Set(result.commits.map((c: any) => c.repository)).size).toBe(20);
		expect(internet.calls.length).toBeLessThan(50);
	});

	it("says so when a branch's history is missing from the answer", async () => {
		gitHubAnswers([[repo("one")]], () => ({ refs: { pageInfo: done, nodes: [{ name: "main", target: { id: "t", history: null } }] } }));
		expect((await list()).incomplete).toBe(true);
	});

	it("says so when something could be missing, and stays under Cloudflare's limit", async () => {
		gitHubAnswers([[repo("busy"), repo("closed")]], (repository) =>
			repository === "R_closed" ? null : { refs: { pageInfo: done, nodes: [branch("main", [commit("a", "2026-12-15T10:00:00Z")], "p2")] } },
		);
		expect(await list()).toMatchObject({ incomplete: true, could_not_read: ["example/closed"] });

		internet.calls = [];
		gitHubAnswers([Array.from({ length: 90 }, (_, i) => repo(`r${i}`))], () => ({ refs: { pageInfo: done, nodes: [] } }));
		const many = await list();
		expect(many.incomplete).toBe(true);
		expect(internet.calls.length).toBeLessThan(50);
		expect(many.could_not_read.length + internet.calls.length - 2).toBe(90);
	});

	describe("the other switches", () => {
		const API = "https://api.github.com";
		const every = allowingEverything(github);
		const look = (name: string, args: unknown) => run(every, name, args, TOKENS);
		const answer = (path: string, body: unknown) => (internet.answers[`GET ${API}${path}`] = () => Response.json(body as object));
		beforeEach(() => {
			internet.answers[`POST ${API}/graphql`] = () => Response.json({ data: { viewer: { id: ME } } });
		});
		const PATCH = "@@ -1 +1 @@\n-SECRET-CODE";
		const full = { sha: "abc", commit: { author: { name: "A", email: "SECRET@MAIL", date: "2026-12-15T10:00:00Z" }, message: "work" }, author: { login: "someone" }, files: [{ filename: "a.ts", status: "modified", additions: 1, deletions: 1, patch: PATCH, raw_url: "SECRET-URL" }] };

		it("shows code only where it says so", async () => {
			answer("/repos/example/one.js/commits/abc", full);
			answer("/repos/example/one.js/compare/main...feature%2Fx", { status: "ahead", commits: [full], files: full.files });
			const asked = { repository: "example/one.js", commit: "abc" };
			const names = await look("list_commit_files", asked);
			expect(names).toMatchObject({ author: "someone", files: [{ filename: "a.ts", additions: 1 }] });
			expect(JSON.stringify(names)).not.toContain("SECRET");
			expect(JSON.stringify(await look("compare_branches", { repository: "example/one.js", base: "main", head: "feature/x" }))).not.toContain("SECRET");
			expect((await look("read_commit", asked)).files[0].changes).toBe(PATCH);
			expect((await look("read_comparison", { repository: "example/one.js", base: "main", head: "feature/x" })).files[0].changes).toBe(PATCH);
		});

		it("reads a text file, and lists a folder without its contents", async () => {
			answer("/repos/example/one/contents/docs/caf%C3%A9%20%23.md", { type: "file", encoding: "base64", path: "docs/café #.md", size: 6, content: "aMOpbGxv\n" });
			expect((await look("read_file", { repository: "example/one", path: "docs/café #.md", ref: "main" })).text).toBe("héllo");
			expect(internet.calls.at(-1)!.url.searchParams.get("ref")).toBe("main");
			await expect(look("list_files", { repository: "example/one", path: "docs/café #.md" })).rejects.toThrow("not a folder");
			answer("/repos/example/one/contents/", [{ name: "a", path: "a", type: "file", size: 1, content: "SECRET" }]);
			expect(await look("list_files", { repository: "example/one" })).toEqual({ items: [{ name: "a", path: "a", type: "file", size: 1 }] });
		});

		it("never lets a name or path lead to another address", async () => {
			for (const path of ["../../../user/repos", "a/../b", "a//b", "/a", "a/.", "a\\b", "a\nb"]) {
				await expect(look("read_file", { repository: "example/one", path }), path).rejects.toThrow("Invalid path");
			}
			for (const repository of ["example/..", "example/one/..", "../user", "example", "example/one?x"]) {
				await expect(look("get_repository", { repository }), repository).rejects.toThrow();
			}
			await look("read_commit", { repository: "example/one", commit: "a/../../x?y#z" }).catch(() => {});
			expect(internet.calls.at(-1)!.url.href).toBe(`${API}/repos/example/one/commits/a%2F..%2F..%2Fx%3Fy%23z`);
			expect(internet.calls.every((c) => c.url.pathname === "/graphql" || c.url.pathname.startsWith("/repos/example/one/"))).toBe(true);
		});
	});

	it("refuses any question that isn't one of its own", async () => {
		const meddling: Service = {
			...own,
			prepare: { routes: [], run: async () => ({}) },
			operations: {
				list_my_commits: { ...github.operations.list_my_commits!, run: (_, call) => call("POST /graphql", { body: { query: "mutation { deleteRef }" } }) },
			},
		};
		await expect(list(WEEK, meddling)).rejects.toThrow("Refused");
		expect(internet.calls).toHaveLength(0);
	});

	it("keeps the organization's token apart, and asks for it when it's missing", async () => {
		await expect(list(WEEK, organization)).rejects.toThrow("The GitHub organization key has not been added");
		gitHubAnswers([[repo("one")]], () => ({ refs: { pageInfo: done, nodes: [] } }));
		await list(WEEK, organization, { ...TOKENS, GITHUB_ORG_COMMITS_TOKEN: "test-org-token" } as unknown as Env);
		expect(internet.calls.every((c) => c.headers.get("Authorization") === "Bearer test-org-token")).toBe(true);
	});

	it("rejects long, backward and unclear periods", async () => {
		for (const period of [{ start: WEEK.end, end: WEEK.start }, { start: "2026-01-01T00:00:00Z", end: "2026-12-01T00:00:00Z" }, { start: "last week", end: "now" }]) {
			await expect(list(period)).rejects.toThrow();
		}
		expect(internet.calls).toHaveLength(0);
	});

	it("passes on nothing GitHub says when it can't answer", async () => {
		internet.answers["POST https://api.github.com/graphql"] = () => Response.json({ errors: [{ message: "SECRET-DETAIL" }] });
		await expect(list()).rejects.toThrow(/^GitHub could not answer that\.$/);
	});
});
