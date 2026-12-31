/** The owner's own account and solidtime keys. */
import { z } from "zod";
import type { Level, Mark, Operation, Route } from "../service";
import { many, type Me, name, one, type Operations, pick, simple } from "./shared";

const PROFILE = ["name", "email", "pending_email", "timezone", "week_start", "send_time_entry_still_running_email"];
const KEY = ["id", "name", "revoked", "created_at", "expires_at"];

/** A request about the owner's own account. solidtime wants the account's ID in the address, so look it up first. */
const onAccount = (options: { level: Level; marks?: readonly Mark[]; title: string; description: string; input?: z.ZodObject; route: Route; profile?: boolean }): Operation<Me> => {
	const { route, profile, input = z.object({}), ...rest } = options;
	return {
		...rest,
		input,
		routes: ["GET /users/me", route],
		run: async (body, call) => {
			const { data } = await call("GET /users/me");
			const answer = await call(route, { params: { user: data.id }, body });
			return profile ? one(PROFILE)(answer) : { done: true };
		},
	};
};

export const account: Operations = {
	get_account: simple({
		level: "read",
		title: "Get account basics",
		description: "Time zone, first day of the week, organization name and currency. Call this before working out dates.",
		route: "GET /users/me",
		show: ({ data }, me) => ({ ...pick(data, ["timezone", "week_start"]), organization: me.organization.name, currency: me.organization.currency }),
	}),
	get_profile: simple({
		level: "read",
		marks: ["PRIVATE"],
		title: "Get the owner's profile",
		description: "The owner's name, email, time zone and email settings in solidtime.",
		route: "GET /users/me",
		show: one(PROFILE),
	}),
	list_api_keys: simple({
		level: "read",
		marks: ["KEYS"],
		title: "List solidtime keys",
		description: "Names and dates of the owner's solidtime API keys. Never the keys themselves.",
		route: "GET /users/me/api-tokens",
		show: many(KEY),
	}),
	revoke_api_key: simple({
		level: "delete",
		marks: ["KEYS"],
		title: "Stop a solidtime key",
		description: "Stops one of the owner's solidtime API keys for good. If it's the proxy's own key, the proxy loses solidtime.",
		input: z.object({ api_key_id: z.string().regex(/^[A-Za-z0-9-]{1,100}$/) }),
		route: "POST /users/me/api-tokens/{api_key}/revoke",
	}),
	delete_api_key: simple({
		level: "delete",
		marks: ["KEYS"],
		title: "Delete a solidtime key",
		description: "Deletes one of the owner's solidtime API keys. If it's the proxy's own key, the proxy loses solidtime.",
		input: z.object({ api_key_id: z.string().regex(/^[A-Za-z0-9-]{1,100}$/) }),
		route: "DELETE /users/me/api-tokens/{api_key}",
	}),
	update_profile: onAccount({
		level: "admin",
		title: "Change the owner's profile",
		description: "Changes the owner's name, time zone, first day of the week or timer reminder. Not the email address.",
		input: z
			.object({
				name,
				timezone: z.string().max(100).describe("Like America/Vancouver"),
				week_start: z.enum(["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]),
				send_time_entry_still_running_email: z.boolean(),
			})
			.partial(),
		route: "PUT /users/{user}",
		profile: true,
	}),
	change_email: onAccount({
		level: "admin",
		marks: ["PRIVATE", "EMAILS"],
		title: "Change the owner's email address",
		description: "Asks solidtime to change the address the owner signs in with. solidtime emails the new address to confirm.",
		input: z.object({ email: z.email() }),
		route: "PUT /users/{user}",
		profile: true,
	}),
	cancel_email_change: onAccount({
		level: "admin",
		title: "Cancel an email change",
		description: "Drops a change of email address that hasn't been confirmed.",
		route: "POST /users/{user}/reset-pending-email",
	}),
	resend_email_confirmation: onAccount({
		level: "admin",
		marks: ["EMAILS"],
		title: "Send the email confirmation again",
		description: "Emails the owner the message that confirms their address again.",
		route: "POST /users/{user}/resend-email-verification",
	}),
};
