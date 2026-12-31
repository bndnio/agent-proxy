/** Who works on a repository, and what they did there. */
import { look, many, type Operations, REPO, version } from "./shared";

export const people: Operations = {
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
