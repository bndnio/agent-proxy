/** solidtime (time tracking). Its keys can't be limited, so every limit is in this proxy. */
import { type AppModule, SafeError } from "../../types";
import { account } from "./account";
import { invoices } from "./invoices";
import type { Me } from "./shared";
import { team } from "./team";
import { time } from "./time";
import { work } from "./work";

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
	operations: { ...account, ...time, ...work, ...invoices, ...team },
};
