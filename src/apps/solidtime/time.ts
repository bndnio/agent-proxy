/** The owner's own time. Nothing in this file can show or change anyone else's: see team.ts for that. */
import { z } from "zod";
import { type Caller, SafeError } from "../../types";
import { id, ids, inOrganization, many, type Me, one, type Operations, pick, simple, timestamp } from "./shared";

export const ENTRY = ["id", "start", "end", "duration", "description", "project_id", "task_id", "tags", "billable", "type"];
export const filters = {
	start: timestamp,
	end: timestamp,
	client_ids: ids.optional(),
	project_ids: ids.optional(),
	billable: z.boolean().optional(),
};
export const paging = { limit: z.number().int().min(1).max(500).default(100), offset: z.number().int().min(0).default(0) };
export const grouping = z.enum(["client", "project", "task", "day", "week", "month", "billable", "description", "tag"]);
export const format = z.enum(["csv", "xlsx", "ods", "pdf"]);
export const link = (answer: any) => pick(answer, ["download_url"]);
/** What can be set on a time entry. */
export const details = {
	billable: z.boolean(),
	description: z.string().max(5000).optional(),
	project_id: id.optional(),
	task_id: id.optional().describe("Needs project_id too"),
	tags: z.array(id).max(50).optional(),
};
export const changes = {
	billable: z.boolean().optional(),
	description: z.string().max(5000).optional(),
	project_id: id.nullable().optional(),
	task_id: id.nullable().optional().describe("Needs project_id too"),
	tags: z.array(id).max(50).optional(),
};

const mine = (me: Me) => ({ member_id: me.memberId });
const now = () => new Date().toISOString().replace(/\.\d+Z$/, "Z");

const LIST = "GET /organizations/{organization}/time-entries";
const RUNNING = "GET /users/me/time-entries/active";
const period = {
	period_start: timestamp.describe("UTC. A period that the entries start in, to check that they are the owner's own"),
	period_end: timestamp,
};
/** solidtime lets an owner change anyone's time by its ID, so check first that every ID is the owner's own. */
async function checkOwn(wanted: string[], { period_start, period_end }: any, call: Caller, me: Me) {
	const { data } = await inOrganization(call, me)(LIST, { query: { ...mine(me), start: period_start, end: period_end, limit: 500 } });
	const own = new Set((data ?? []).map((entry: any) => entry.id));
	if (!wanted.every((entry) => own.has(entry))) throw new SafeError("Not every entry is among the owner's own time in that period. Nothing was changed.");
}
/** The owner's running time entry in the chosen organization. solidtime's own route spans all of them. */
async function running(call: Caller, me: Me) {
	try {
		const { data } = await call(RUNNING);
		return data?.organization_id === me.organization.id ? data : null;
	} catch (error) {
		if (error instanceof SafeError && error.status === 404) return null;
		throw error;
	}
}

export const time: Operations = {
	list_time_entries: simple({
		level: "read",
		title: "List time entries",
		description: "The owner's own time entries that start in a period, newest first. Duration is in seconds. If meta.total is higher than the number returned, call again with offset.",
		input: z.object({ ...filters, ...paging }),
		route: LIST,
		fixed: mine,
		show: many(ENTRY),
	}),
	summarize_time: simple({
		level: "read",
		title: "Total up time",
		description: "Totals of the owner's own time in a period, optionally grouped. seconds / 3600 = hours. cost is in cents.",
		input: z.object({ ...filters, group: grouping.optional(), sub_group: grouping.optional() }),
		route: "GET /organizations/{organization}/time-entries/aggregate",
		fixed: mine,
		show: (answer) => answer.data,
	}),
	get_running_timer: {
		level: "read",
		title: "Get the running timer",
		description: "The owner's running time entry, or null when no timer is running.",
		input: z.object({}),
		routes: [RUNNING],
		run: async (_, call, me) => {
			const entry = await running(call, me);
			return { running: entry && pick(entry, ENTRY) };
		},
	},
	get_dashboard: {
		level: "read",
		title: "Get a dashboard chart",
		description: "One of solidtime's dashboard charts of the owner's own time. Durations are in seconds, amounts in cents.",
		input: z.object({
			chart: z.enum([
				"daily-tracked-hours", "last-seven-days", "latest-tasks", "total-weekly-time", "total-weekly-billable-time",
				"total-weekly-billable-amount", "weekly-history", "weekly-project-overview",
			]),
		}),
		routes: ["GET /organizations/{organization}/charts/{chart}"],
		run: (args, call, me) => inOrganization(call, me)("GET /organizations/{organization}/charts/{chart}", { params: { chart: args.chart } }),
	},

	create_time_entry: simple({
		level: "write",
		title: "Add a time entry",
		description: "Adds one finished time entry for the owner.",
		input: z.object({ start: timestamp, end: timestamp, ...details }),
		route: "POST /organizations/{organization}/time-entries",
		fixed: mine,
		show: one(ENTRY),
	}),
	start_timer: simple({
		level: "write",
		title: "Start a timer",
		description: "Starts a timer for the owner now.",
		input: z.object(details),
		route: "POST /organizations/{organization}/time-entries",
		fixed: (me) => ({ ...mine(me), start: now() }),
		show: one(ENTRY),
	}),
	stop_timer: {
		level: "write",
		title: "Stop the timer",
		description: "Stops the owner's running timer now.",
		input: z.object({}),
		routes: [RUNNING, "PUT /organizations/{organization}/time-entries/{time_entry}"],
		run: async (_, call, me) => {
			const entry = await running(call, me);
			if (!entry) throw new SafeError("No timer is running.");
			const answer = await inOrganization(call, me)("PUT /organizations/{organization}/time-entries/{time_entry}", {
				params: { time_entry: entry.id },
				body: { end: now() },
			});
			return one(ENTRY)(answer);
		},
	},
	update_time_entry: {
		level: "write",
		title: "Change a time entry",
		description: "Changes one of the owner's own time entries. Give only what should change.",
		input: z.object({ time_entry_id: id, ...period, start: timestamp.optional(), end: timestamp.optional(), ...changes }),
		routes: [LIST, "PUT /organizations/{organization}/time-entries/{time_entry}"],
		run: async ({ time_entry_id, period_start, period_end, ...body }, call, me) => {
			await checkOwn([time_entry_id], { period_start, period_end }, call, me);
			const answer = await inOrganization(call, me)("PUT /organizations/{organization}/time-entries/{time_entry}", {
				params: { time_entry: time_entry_id },
				body,
			});
			return one(ENTRY)(answer);
		},
	},
	update_time_entries: {
		level: "write",
		title: "Change several time entries",
		description: "Makes the same change to up to 50 of the owner's own time entries. Give only what should change. Returns the IDs that worked and that didn't.",
		input: z.object({ time_entry_ids: ids, ...period, ...changes }),
		routes: [LIST, "PATCH /organizations/{organization}/time-entries"],
		run: async ({ time_entry_ids, period_start, period_end, ...changes }, call, me) => {
			await checkOwn(time_entry_ids, { period_start, period_end }, call, me);
			return inOrganization(call, me)("PATCH /organizations/{organization}/time-entries", { body: { ids: time_entry_ids, changes } });
		},
	},
	delete_time_entries: {
		level: "delete",
		title: "Delete time entries",
		description: "Deletes up to 50 of the owner's own time entries.",
		input: z.object({ time_entry_ids: ids, ...period }),
		routes: [LIST, "DELETE /organizations/{organization}/time-entries"],
		run: async ({ time_entry_ids, ...within }, call, me) => {
			await checkOwn(time_entry_ids, within, call, me);
			return inOrganization(call, me)("DELETE /organizations/{organization}/time-entries", { query: { ids: time_entry_ids } });
		},
	},
	export_time_entries: simple({
		level: "share",
		title: "Export time entries to a file",
		description: "Makes a file of the owner's own time entries. Returns a download link that works for 5 minutes without signing in.",
		input: z.object({ ...filters, format }),
		route: "GET /organizations/{organization}/time-entries/export",
		fixed: mine,
		show: link,
	}),
	export_time_totals: simple({
		level: "share",
		title: "Export time totals to a file",
		description: "Makes a file of the owner's own time, added up. Returns a download link that works for a few minutes without signing in.",
		input: z.object({ ...filters, format, group: grouping, sub_group: grouping, history_group: z.enum(["day", "week", "month", "year"]) }),
		route: "GET /organizations/{organization}/time-entries/aggregate/export",
		fixed: mine,
		show: link,
	}),
};
