/** Imports into solidtime, and exports of the whole organization. */
import { z } from "zod";
import { id, many, one, type Operations, page, pick, simple } from "./shared";

const EXPORT = ["id", "status", "download_available", "error_message", "started_at", "finished_at"];
const IMPORT = ["id", "type", "source", "status", "report", "error_message", "started_at", "finished_at"];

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
