/** What a repository is and what it has: branches, tags, releases, packages. */
import { z } from "zod";
import { look, many, more, type Operations, PER_PAGE, pick, REPO } from "./shared";

export const repositories: Operations = {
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
