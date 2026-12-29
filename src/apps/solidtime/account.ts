/** The owner's account, the organization, keys, imports and exports. */
import { z } from "zod";
import type { Level, Mark, Operation, Route } from "../../types";
import { id, many, type Me, name, one, type Operations, page, pick, rate, simple } from "./shared";

const PROFILE = ["name", "email", "pending_email", "timezone", "week_start", "send_time_entry_still_running_email"];
const settings = {
	employees_can_see_billable_rates: z.boolean(),
	employees_can_manage_tasks: z.boolean(),
	prevent_overlapping_time_entries: z.boolean(),
	breaks_enabled: z.boolean(),
	number_format: z.enum(["point-comma", "comma-point", "space-comma", "space-point", "apostrophe-point"]),
	currency_format: z.enum([
		"iso-code-before-with-space", "iso-code-after-with-space", "symbol-before", "symbol-after", "symbol-before-with-space", "symbol-after-with-space",
	]),
	date_format: z.enum([
		"point-separated-d-m-yyyy", "slash-separated-mm-dd-yyyy", "slash-separated-dd-mm-yyyy", "hyphen-separated-dd-mm-yyyy",
		"hyphen-separated-mm-dd-yyyy", "hyphen-separated-yyyy-mm-dd",
	]),
	interval_format: z.enum(["decimal", "hours-minutes", "hours-minutes-colon-separated", "hours-minutes-seconds-colon-separated"]),
	time_format: z.enum(["12-hours", "24-hours"]),
};
const ORGANIZATION = ["id", "name", "currency", "is_personal", "billable_rate", ...Object.keys(settings)];
const EXPORT = ["id", "status", "download_available", "error_message", "started_at", "finished_at"];
const IMPORT = ["id", "type", "source", "status", "report", "error_message", "started_at", "finished_at"];
const KEY = ["id", "name", "revoked", "created_at", "expires_at"];
const items = (answer: any) => ({ items: answer });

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

export const organization: Operations = {
	get_organization: simple({
		level: "read",
		title: "Get the organization's settings",
		description: "The organization's name, currency, default rate and formats.",
		route: "GET /organizations/{organization}",
		show: one(ORGANIZATION),
	}),
	list_organizations: simple({
		level: "read",
		title: "List organizations",
		description: "The organizations the owner's login belongs to, and their role in each. Everything else here works in one of them.",
		route: "GET /users/me/memberships",
		show: many(["organization", "role"]),
	}),
	list_currencies: simple({ level: "read", title: "List currencies", description: "Currencies solidtime knows.", route: "GET /currencies", show: items }),
	list_countries: simple({ level: "read", title: "List countries", description: "Country codes for addresses.", route: "GET /countries", show: items }),
	list_time_zones: simple({ level: "read", title: "List time zones", description: "Time zones solidtime knows.", route: "GET /time-zones", show: items }),
	switch_organization: simple({
		level: "admin",
		title: "Switch organization in solidtime",
		description: "Changes which organization solidtime opens for the owner. It doesn't change which one this proxy uses.",
		input: z.object({ organization_id: id }),
		route: "PUT /users/me/current-organization",
	}),
	create_organization: simple({
		level: "admin",
		title: "Make an organization",
		description: "Makes a new organization that the owner belongs to. This proxy then needs to be told which one to use.",
		input: z.object({ name }),
		route: "POST /organizations",
		show: one(ORGANIZATION),
	}),
	update_organization: simple({
		level: "admin",
		title: "Change the organization's settings",
		description: "Changes the organization's name, currency, formats or what employees can see. Not its rate. Give only what should change.",
		input: z.object({ name, currency: z.string().regex(/^[A-Z]{3}$/), ...settings }).partial(),
		route: "PUT /organizations/{organization}",
		show: one(ORGANIZATION),
	}),
	change_organization_rate: simple({
		level: "admin",
		marks: ["MONEY", "PERMANENT"],
		title: "Change the organization's rate",
		description: "Changes the default hourly rate. solidtime applies it to past time that has no other rate as well.",
		input: z.object({ billable_rate: rate }),
		route: "PUT /organizations/{organization}",
		show: one(ORGANIZATION),
	}),
	cancel_trial: simple({
		level: "admin",
		marks: ["MONEY", "PERMANENT"],
		title: "Cancel the trial",
		description: "Ends solidtime's trial. The organization moves to the free plan right away.",
		route: "POST /organizations/{organization}/trial/cancel",
	}),
};

export const files: Operations = {
	list_importers: simple({
		level: "read",
		title: "List import types",
		description: "The kinds of file solidtime can import.",
		route: "GET /organizations/{organization}/importers",
		show: many(["key", "name", "description"]),
	}),
	list_imports: simple({
		level: "read",
		title: "List imports",
		description: "Earlier imports and how they went.",
		input: z.object({ page }),
		route: "GET /organizations/{organization}/imports",
		show: many(IMPORT),
	}),
	get_import: simple({
		level: "read",
		title: "Get one import",
		description: "How one import is going, and what it added.",
		input: z.object({ import_id: id }),
		route: "GET /organizations/{organization}/imports/{import}",
		show: one(IMPORT),
	}),
	list_exports: simple({
		level: "read",
		title: "List full exports",
		description: "Earlier exports of the whole organization.",
		input: z.object({ page }),
		route: "GET /organizations/{organization}/exports",
		show: many(EXPORT),
	}),
	get_export: simple({
		level: "read",
		title: "Get one full export",
		description: "Whether an export of the whole organization is ready.",
		input: z.object({ export_id: id }),
		route: "GET /organizations/{organization}/exports/{export}",
		show: one(EXPORT),
	}),
	start_import: simple({
		level: "write",
		marks: ["OTHERS", "PERMANENT"],
		title: "Import a file",
		description: "Adds clients, projects, tasks, time and people from a file. There is no way to take a whole import back. Follow it with get_import.",
		input: z.object({
			type: z.string().regex(/^[a-z0-9_]{1,50}$/).describe("A key from list_importers"),
			data: z.base64().max(1_000_000).describe("The file, in base64"),
		}),
		route: "POST /organizations/{organization}/import",
		show: one(IMPORT),
	}),
	start_export: simple({
		level: "share",
		marks: ["OTHERS", "PRIVATE"],
		title: "Start a full export",
		description: "Makes a file with everything in the organization. Follow it with get_export.",
		route: "POST /organizations/{organization}/export",
		show: one(EXPORT),
	}),
	download_export: simple({
		level: "share",
		marks: ["OTHERS", "PRIVATE"],
		title: "Download a full export",
		description: "Returns a link to a file with everything in the organization. It works for 10 minutes without signing in.",
		input: z.object({ export_id: id }),
		route: "GET /organizations/{organization}/exports/{export}/download",
		show: (answer) => pick(answer, ["download_url"]),
	}),
};
