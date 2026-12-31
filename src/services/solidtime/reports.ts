/** Saved reports, and their public links. */
import { z } from "zod";
import type { Caller } from "../service";
import { filters, grouping } from "./entry";
import { id, ids, inOrganization, many, type Me, name, one, type Operations, page, simple, timestamp } from "./shared";

const REPORT = ["id", "name", "description", "is_public", "public_until", "created_at", "updated_at"];

const report = {
	name,
	description: z.string().max(5000).optional(),
	...filters,
	group: grouping,
	sub_group: grouping,
	history_group: z.enum(["day", "week", "month", "year"]),
};
const REPORTS = "POST /organizations/{organization}/reports";
const saveReport = async ({ name, description, ...properties }: any, member_ids: string[] | null, call: Caller, me: Me) =>
	one([...REPORT, "properties"])(await inOrganization(call, me)(REPORTS, { body: { name, description, is_public: false, properties: { ...properties, member_ids } } }));

export const reports: Operations = {
	list_reports: simple({
		level: "read",
		title: "List saved reports",
		description: "Saved reports, and whether each has a public link. The links themselves are left out.",
		input: z.object({ page }),
		route: "GET /organizations/{organization}/reports",
		show: many(REPORT),
	}),
	get_report: simple({
		level: "read",
		title: "Get a saved report's settings",
		description: "What one saved report covers: period, filters and grouping. Use summarize_time for the numbers.",
		input: z.object({ report_id: id }),
		route: "GET /organizations/{organization}/reports/{report}",
		show: one([...REPORT, "properties"]),
	}),
	create_report: {
		level: "write",
		title: "Save a report",
		description: "Saves a report of the owner's own time in a period. It has no public link.",
		input: z.object(report),
		routes: [REPORTS],
		run: (args, call, me) => saveReport(args, [me.memberId], call, me),
	},
	create_team_report: {
		level: "write",
		marks: ["OTHERS"],
		title: "Save a report of the team's time",
		description: "Saves a report of everyone's time in a period, or of the members given. It has no public link.",
		input: z.object({ ...report, member_ids: ids.optional() }),
		routes: [REPORTS],
		run: ({ member_ids, ...args }, call, me) => saveReport(args, member_ids ?? null, call, me),
	},
	update_report: simple({
		level: "write",
		title: "Rename a saved report",
		description: "Changes a saved report's name or description.",
		input: z.object({ report_id: id, name: name.optional(), description: z.string().max(5000).nullable().optional() }),
		route: "PUT /organizations/{organization}/reports/{report}",
		show: one(REPORT),
	}),
	delete_report: simple({
		level: "delete",
		title: "Delete a saved report",
		description: "Deletes a saved report and its public link. The time in it stays.",
		input: z.object({ report_id: id }),
		route: "DELETE /organizations/{organization}/reports/{report}",
	}),
	share_report: simple({
		level: "share",
		marks: ["OTHERS", "PUBLIC"],
		title: "Give a report a public link",
		description: "Makes a link that lets anyone see a saved report without signing in, until the date given. Returns the link.",
		input: z.object({ report_id: id, public_until: timestamp }),
		route: "PUT /organizations/{organization}/reports/{report}",
		fixed: () => ({ is_public: true }),
		show: one([...REPORT, "shareable_link"]),
	}),
	stop_sharing_report: simple({
		level: "share",
		title: "Take a report's public link away",
		description: "Makes a saved report private again. Its public link stops working.",
		input: z.object({ report_id: id }),
		route: "PUT /organizations/{organization}/reports/{report}",
		fixed: () => ({ is_public: false }),
		show: one(REPORT),
	}),
};
