/** One GitHub organization, with a token of its own. It uses the code in ../github. */
import { GITHUB } from "../github";
import { myCommits } from "../github/my_commits";
import type { Me } from "../github/shared";
import { inAreas, type Service } from "../service";
import { PERMISSIONS } from "./permissions";

export const githubOrg: Service<Me> = {
	id: "github_org",
	title: "GitHub organization",
	secret: "GITHUB_ORG_COMMITS_TOKEN",
	permissions: PERMISSIONS,
	...GITHUB,
	...inAreas({
		commits: { title: "Commits", operations: myCommits },
	}),
};
