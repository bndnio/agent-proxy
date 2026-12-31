/** Projects, clients, tasks and tags. */
import { z } from "zod";
import type { Caller } from "../service";
import { archived, id, inOrganization, many, type Me, name, one, type Operations, page, rate, simple } from "./shared";

const PROJECT = ["id", "name", "color", "client_id", "is_archived", "is_billable", "is_public", "billable_rate", "estimated_time", "spent_time"];
const CLIENT = ["id", "name", "is_archived"];
const TASK = ["id", "name", "project_id", "is_done", "estimated_time", "spent_time"];
const TAG = ["id", "name"];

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
