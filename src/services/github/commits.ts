/** Commits. The owner's own are in my_commits.ts, everyone's are here. */
import { code, fileNames } from "./code";
import { myCommits } from "./my_commits";
import { look, many, MESSAGE_LENGTH, type Operations, pick, REPO, timestamp, version } from "./shared";

const commit = (c: any) => ({
	sha: c.sha,
	author: c.author?.login ?? c.commit?.author?.name,
	authored_at: c.commit?.author?.date,
	committed_at: c.commit?.committer?.date,
	message: c.commit?.message?.slice(0, MESSAGE_LENGTH),
});

export const commits: Operations = {
	...myCommits,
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
