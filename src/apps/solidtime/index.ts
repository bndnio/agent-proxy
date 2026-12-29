/** solidtime (time tracking). Its keys can't be limited, so every limit is in this proxy. */
import { type AppModule, inAreas, SafeError } from "../../types";
import { account, files, organization } from "./account";
import { invoices } from "./invoices";
import type { Me } from "./shared";
import { members, teamTime } from "./team";
import { time } from "./time";
import { goals, projects, reports } from "./work";

export const solidtime: AppModule<Me> = {
	id: "solidtime",
	title: "solidtime",
	baseUrl: "https://app.solidtime.io/api/v1",
	secret: "SOLIDTIME_API_TOKEN",
	prepare: {
		routes: ["GET /users/me/memberships"],
		run: async (call, settings) => {
			const memberships: any[] = (await call("GET /users/me/memberships")).data ?? [];
			const matches = settings.organization
				? memberships.filter((m) => m.organization?.id === settings.organization)
				: memberships;
			if (matches.length !== 1) {
				throw new SafeError(
					matches.length === 0
						? "The solidtime organization was not found."
						: 'This solidtime login has several organizations. The owner needs to fill in "organization" in permissions.ts.',
				);
			}
			return { organization: matches[0].organization, memberId: matches[0].id };
		},
	},
	...inAreas({
		time: { title: "Your time", operations: time },
		projects: { title: "Projects, clients, tasks and tags", operations: projects },
		invoices: { title: "Invoices", operations: invoices },
		reports: { title: "Saved reports", operations: reports },
		goals: { title: "Goals", operations: goals },
		team_time: { title: "The team's time", operations: teamTime },
		members: { title: "Members and invitations", operations: members },
		account: { title: "Your account and keys", operations: account },
		organization: { title: "The organization and its plan", operations: organization },
		files: { title: "Imports and exports", operations: files },
	}),
};
