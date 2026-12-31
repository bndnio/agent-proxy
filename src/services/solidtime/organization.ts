/** The organization's settings and its plan. */
import { z } from "zod";
import { id, many, name, one, type Operations, rate, simple } from "./shared";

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
const items = (answer: any) => ({ items: answer });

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
