/** Time goals, yours and the organization's. */
import { z } from "zod";
import { archived, id, ids, many, name, one, type Operations, page, simple } from "./shared";

const GOAL = ["id", "name", "type", "comparison", "target_seconds", "period", "member_id", "timezone", "week_start", "is_archived", "filters", "progress"];

const goal = {
	comparison: z.enum(["at_least", "less_than"]),
	target_seconds: z.number().int().min(1).max(2_147_483_647),
	period: z.enum(["day", "week", "month"]),
	filters: z.object({ project_ids: ids, client_ids: ids, task_ids: ids, tag_ids: ids, billable: z.boolean() }).partial().optional(),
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
