/** Projects, clients, tasks, tags, goals and saved reports. */
import { z } from "zod";
import type { Caller } from "../../types";
import { archived, id, ids, inOrganization, many, type Me, name, one, type Operations, page, rate, simple, timestamp } from "./shared";
import { filters, grouping } from "./time";

const PROJECT = ["id", "name", "color", "client_id", "is_archived", "is_billable", "is_public", "billable_rate", "estimated_time", "spent_time"];
const CLIENT = ["id", "name", "is_archived"];
const TASK = ["id", "name", "project_id", "is_done", "estimated_time", "spent_time"];
const TAG = ["id", "name"];
const GOAL = ["id", "name", "type", "comparison", "target_seconds", "period", "member_id", "timezone", "week_start", "is_archived", "filters", "progress"];
const REPORT = ["id", "name", "description", "is_public", "public_until", "created_at", "updated_at"];

const color = z.string().regex(/^#[0-9a-f]{6}$/, "Use a color like #4caf50");
const seconds = z.number().int().min(0).max(2_147_483_647).nullable().describe("Seconds, or null for none");

const SHOW = "GET /organizations/{organization}/projects/{project}";
const CHANGE = "PUT /organizations/{organization}/projects/{project}";
/** solidtime takes a missing client as "no client", on the project and on all its time. So send what is there now, plus the change. */
async function changeProject({ project_id, ...changes }: any, call: Caller, me: Me) {
	const ask = inOrganization(call, me);
	const params = { project: project_id };
	const { data } = await ask(SHOW, { params });
	return one(PROJECT)(await ask(CHANGE, { params, body: { name: data.name, color: data.color, is_billable: data.is_billable, client_id: data.client_id, ...changes } }));
}

const goal = {
	comparison: z.enum(["at_least", "less_than"]),
	target_seconds: z.number().int().min(1).max(2_147_483_647),
	period: z.enum(["day", "week", "month"]),
	filters: z.object({ project_ids: ids, client_ids: ids, task_ids: ids, tag_ids: ids, billable: z.boolean() }).partial().optional(),
};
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

export const projects: Operations = {
	list_projects: simple({
		level: "read",
		title: "List projects",
		description: "Projects with their client and rate. billable_rate is in cents per hour. Times are in seconds.",
		input: z.object({ page, archived }),
		route: "GET /organizations/{organization}/projects",
		show: many(PROJECT.filter((field) => field !== "color" && field !== "is_public")),
	}),
	get_project: simple({
		level: "read",
		title: "Get one project",
		description: "One project with its client and rate. billable_rate is in cents per hour. Times are in seconds.",
		input: z.object({ project_id: id }),
		route: SHOW,
		show: one(PROJECT),
	}),
	create_project: simple({
		level: "write",
		title: "Add a project",
		description: "Adds a project. is_public makes it visible to everyone in the organization.",
		input: z.object({
			name, color: color.default("#4caf50"), is_billable: z.boolean(), client_id: id.optional(),
			billable_rate: rate.optional(), estimated_time: seconds.optional(), is_public: z.boolean().default(false),
		}),
		route: "POST /organizations/{organization}/projects",
		show: one(PROJECT),
	}),
	update_project: {
		level: "write",
		title: "Change a project",
		description: "Changes a project's name, color, client, estimate or status, but not its rate. Give only what should change. A new client also applies to the project's past time.",
		input: z.object({
			project_id: id, name: name.optional(), color: color.optional(), client_id: id.nullable().optional(), is_billable: z.boolean().optional(),
			estimated_time: seconds.optional(), is_archived: z.boolean().optional(), is_public: z.boolean().optional(),
		}),
		routes: [SHOW, CHANGE],
		run: changeProject,
	},
	change_project_rate: {
		level: "write",
		marks: ["MONEY", "PERMANENT"],
		title: "Change a project's rate",
		description: "Changes a project's hourly rate. solidtime applies it to the project's past time as well.",
		input: z.object({ project_id: id, billable_rate: rate }),
		routes: [SHOW, CHANGE],
		run: changeProject,
	},
	delete_project: simple({
		level: "delete",
		title: "Delete a project",
		description: "Deletes a project. solidtime refuses while it has tasks or time.",
		input: z.object({ project_id: id }),
		route: "DELETE /organizations/{organization}/projects/{project}",
	}),

	list_clients: simple({
		level: "read",
		title: "List clients",
		description: "Client names and IDs.",
		input: z.object({ page, archived }),
		route: "GET /organizations/{organization}/clients",
		show: many(CLIENT),
	}),
	create_client: simple({
		level: "write",
		title: "Add a client",
		description: "Adds a client.",
		input: z.object({ name }),
		route: "POST /organizations/{organization}/clients",
		show: one(CLIENT),
	}),
	update_client: simple({
		level: "write",
		title: "Change a client",
		description: "Renames, archives or restores a client. Always give the name, even if it stays the same.",
		input: z.object({ client_id: id, name, is_archived: z.boolean().optional() }),
		route: "PUT /organizations/{organization}/clients/{client}",
		show: one(CLIENT),
	}),
	delete_client: simple({
		level: "delete",
		title: "Delete a client",
		description: "Deletes a client. solidtime refuses while it has projects.",
		input: z.object({ client_id: id }),
		route: "DELETE /organizations/{organization}/clients/{client}",
	}),

	list_tasks: simple({
		level: "read",
		title: "List tasks",
		description: "Task names and the project each belongs to.",
		input: z.object({ page, project_id: id.optional(), done: z.enum(["true", "false", "all"]).default("false") }),
		route: "GET /organizations/{organization}/tasks",
		show: many(TASK),
	}),
	create_task: simple({
		level: "write",
		title: "Add a task",
		description: "Adds a task to a project.",
		input: z.object({ project_id: id, name, estimated_time: seconds.optional() }),
		route: "POST /organizations/{organization}/tasks",
		show: one(TASK),
	}),
	update_task: simple({
		level: "write",
		title: "Change a task",
		description: "Renames a task, changes its estimate, or marks it done or not done. Always give the name, even if it stays the same.",
		input: z.object({ task_id: id, name, is_done: z.boolean().optional(), estimated_time: seconds.optional() }),
		route: "PUT /organizations/{organization}/tasks/{task}",
		show: one(TASK),
	}),
	delete_task: simple({
		level: "delete",
		title: "Delete a task",
		description: "Deletes a task. solidtime refuses while it has time.",
		input: z.object({ task_id: id }),
		route: "DELETE /organizations/{organization}/tasks/{task}",
	}),

	list_tags: simple({
		level: "read",
		title: "List tags",
		description: "Tag names and IDs.",
		input: z.object({ page }),
		route: "GET /organizations/{organization}/tags",
		show: many(TAG),
	}),
	create_tag: simple({
		level: "write",
		title: "Add a tag",
		description: "Adds a tag.",
		input: z.object({ name }),
		route: "POST /organizations/{organization}/tags",
		show: one(TAG),
	}),
	update_tag: simple({
		level: "write",
		title: "Rename a tag",
		description: "Renames a tag everywhere it is used.",
		input: z.object({ tag_id: id, name }),
		route: "PUT /organizations/{organization}/tags/{tag}",
		show: one(TAG),
	}),
	delete_tag: simple({
		level: "delete",
		title: "Delete a tag",
		description: "Deletes a tag. solidtime refuses while time uses it.",
		input: z.object({ tag_id: id }),
		route: "DELETE /organizations/{organization}/tags/{tag}",
	}),
};

export const goals: Operations = {
	list_goals: simple({
		level: "read",
		marks: ["OTHERS"],
		title: "List goals",
		description: "Time goals and their progress: the owner's, and those for the organization.",
		input: z.object({ page, type: z.enum(["personal", "organization"]).optional(), archived }),
		route: "GET /organizations/{organization}/goals",
		show: many(GOAL),
	}),
	get_goal: simple({
		level: "read",
		marks: ["OTHERS"],
		title: "Get one goal",
		description: "One time goal and its progress.",
		input: z.object({ goal_id: id }),
		route: "GET /organizations/{organization}/goals/{goal}",
		show: one(GOAL),
	}),
	create_goal: simple({
		level: "write",
		title: "Add a goal",
		description: "Adds a time goal, for the owner (personal) or for everyone in the organization.",
		input: z.object({ name, type: z.enum(["personal", "organization"]), ...goal }),
		route: "POST /organizations/{organization}/goals",
		show: one(GOAL),
	}),
	update_goal: simple({
		level: "write",
		title: "Change a goal",
		description: "Changes or archives a time goal. Give only what should change, but filters are replaced as a whole.",
		input: z.object({ goal_id: id, ...z.object({ name, ...goal, is_archived: z.boolean() }).partial().shape }),
		route: "PUT /organizations/{organization}/goals/{goal}",
		show: one(GOAL),
	}),
	delete_goal: simple({
		level: "delete",
		title: "Delete a goal",
		description: "Deletes a time goal.",
		input: z.object({ goal_id: id }),
		route: "DELETE /organizations/{organization}/goals/{goal}",
	}),
};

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
