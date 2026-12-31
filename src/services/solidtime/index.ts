/** solidtime (time tracking). Its keys can't be limited, so every limit is in this proxy. */
import { SafeError } from "../../shared/errors";
import { inAreas, type Service } from "../service";
import { account } from "./account";
import { files } from "./files";
import { goals } from "./goals";
import { invoices } from "./invoices";
import { members } from "./members";
import { organization } from "./organization";
import { PERMISSIONS } from "./permissions";
import { projects } from "./projects";
import { reports } from "./reports";
import type { Me } from "./shared";
import { team_time } from "./team_time";
import { time } from "./time";

export const solidtime: Service<Me> = {
	id: "solidtime",
	title: "solidtime",
	baseUrl: "https://app.solidtime.io/api/v1",
	secret: "SOLIDTIME_API_TOKEN",
	permissions: PERMISSIONS,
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
						: 'This solidtime login has several organizations. The owner needs to fill in "organization" in src/services/solidtime/permissions.ts.',
				);
			}
			return { organization: matches[0].organization, memberId: matches[0].id };
		},
	},
	// The code for each area is in the file of the same name.
	...inAreas({
		time: { title: "Your time", operations: time },
		projects: { title: "Projects, clients, tasks and tags", operations: projects },
		invoices: { title: "Invoices", operations: invoices },
		reports: { title: "Saved reports", operations: reports },
		goals: { title: "Goals", operations: goals },
		team_time: { title: "The team's time", operations: team_time },
		members: { title: "Members and invitations", operations: members },
		account: { title: "Your account and keys", operations: account },
		organization: { title: "The organization and its plan", operations: organization },
		files: { title: "Imports and exports", operations: files },
	}),
};
