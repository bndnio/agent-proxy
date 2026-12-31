/** What a time entry looks like, and how to ask for some. For time.ts, team_time.ts and reports.ts. */
import { z } from "zod";
import { id, ids, pick, timestamp } from "./shared";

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
