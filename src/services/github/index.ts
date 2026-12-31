/**
 * GitHub, only for looking, with a token for the owner's own account.
 *
 * A GitHub token covers one account or one organization, never both. So an organization is a
 * service of its own, with its own token: see ../github_org. Which private repositories each
 * can see is chosen in the token.
 */
import { SafeError } from "../../shared/errors";
import { inAreas, type Service } from "../service";
import { commits } from "./commits";
import { files } from "./files";
import { QUESTIONS } from "./my_commits";
import { people } from "./people";
import { PERMISSIONS } from "./permissions";
import { repositories } from "./repositories";
import { ask, type Me } from "./shared";

const WHO = "query Who { viewer { id } }";

/** What both GitHub services have in common. */
export const GITHUB = {
	baseUrl: "https://api.github.com",
	// GitHub's query address takes POST even for reading. The proxy sends these exact questions there and no others.
	readQueries: [WHO, ...QUESTIONS],
	prepare: {
		routes: ["POST /graphql"],
		run: async (call) => {
			const id = (await ask(call, WHO))?.viewer?.id;
			if (typeof id !== "string") throw new SafeError("GitHub did not say whose token this is.");
			return { id };
		},
	},
} as const satisfies Partial<Service<Me>>;

export const github: Service<Me> = {
	id: "github",
	title: "GitHub",
	secret: "GITHUB_COMMITS_TOKEN",
	permissions: PERMISSIONS,
	...GITHUB,
	...inAreas({
		commits: { title: "Commits", operations: commits },
		repositories: { title: "Repositories", operations: repositories },
		files: { title: "Files and code", operations: files },
		people: { title: "People", operations: people },
	}),
};
