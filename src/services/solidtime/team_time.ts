/** Everyone's time, yours included. Your own time alone is in time.ts. */
import { z } from "zod";
import { changes, details, ENTRY, filters, format, grouping, link, paging } from "./entry";
import { id, ids, many, one, type Operations, simple, timestamp } from "./shared";

const TEAM_ENTRY = [...ENTRY, "user_id"];
const someMembers = { member_ids: ids.optional().describe("From list_members. Leave out for everyone") };
const teamGrouping = z.enum([...grouping.options, "user"]);
const TIME = "/organizations/{organization}/time-entries";

export const team_time: Operations = {
	list_team_time_entries: simple({
		level: "read",
		marks: ["OTHERS"],
		title: "List the team's time entries",
		description: "Everyone's time entries that start in a period, newest first. Duration is in seconds.",
		input: z.object({ ...filters, ...someMembers, ...paging }),
		route: `GET ${TIME}`,
		show: many(TEAM_ENTRY),
	}),
	summarize_team_time: simple({
		level: "read",
		marks: ["OTHERS"],
		title: "Total up the team's time",
		description: "Totals of everyone's time in a period, optionally grouped. seconds / 3600 = hours. cost is in cents.",
		input: z.object({ ...filters, ...someMembers, group: teamGrouping.optional(), sub_group: teamGrouping.optional() }),
		route: `GET ${TIME}/aggregate`,
		show: (answer) => answer.data,
	}),
	get_team_activity: simple({
		level: "read",
		marks: ["OTHERS"],
		title: "Get the team's latest activity",
		description: "Who worked on what most recently.",
		route: "GET /organizations/{organization}/charts/latest-team-activity",
		show: (answer) => answer,
	}),
	create_team_time_entry: simple({
		level: "write",
		marks: ["OTHERS"],
		title: "Add a time entry for a member",
		description: "Adds one finished time entry for any member.",
		input: z.object({ member_id: id, start: timestamp, end: timestamp, ...details }),
		route: `POST ${TIME}`,
		show: one(TEAM_ENTRY),
	}),
	update_team_time_entries: simple({
		level: "write",
		marks: ["OTHERS"],
		title: "Change anyone's time entries",
		description: "Makes the same change to up to 50 time entries of anyone's, or moves them to another member. Returns the IDs that worked and that didn't.",
		input: z.object({ ids, changes: z.object({ ...changes, member_id: id.optional() }) }),
		route: `PATCH ${TIME}`,
		show: (answer) => answer,
	}),
	delete_team_time_entries: simple({
		level: "delete",
		marks: ["OTHERS"],
		title: "Delete anyone's time entries",
		description: "Deletes up to 50 time entries of anyone's.",
		input: z.object({ ids }),
		route: `DELETE ${TIME}`,
		show: (answer) => answer,
	}),
	export_team_time_entries: simple({
		level: "share",
		marks: ["OTHERS"],
		title: "Export the team's time entries to a file",
		description: "Makes a file of everyone's time entries. Returns a download link that works for 5 minutes without signing in.",
		input: z.object({ ...filters, ...someMembers, format }),
		route: `GET ${TIME}/export`,
		show: link,
	}),
	export_team_time_totals: simple({
		level: "share",
		marks: ["OTHERS"],
		title: "Export the team's time totals to a file",
		description: "Makes a file of everyone's time, added up. Returns a download link that works for a few minutes without signing in.",
		input: z.object({ ...filters, ...someMembers, format, group: teamGrouping, sub_group: teamGrouping, history_group: z.enum(["day", "week", "month", "year"]) }),
		route: `GET ${TIME}/aggregate/export`,
		show: link,
	}),
};
