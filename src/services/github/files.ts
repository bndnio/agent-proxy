/** The files in a repository, and what's in them. */
import { z } from "zod";
import { SafeError } from "../../shared/errors";
import { MAX_CODE } from "./code";
import { look, type Operations, pick, REPO, version } from "./shared";

export const files: Operations = {
	list_files: look({
		title: "List files",
		description: "File and folder names in one folder, with sizes. Not what's in them.",
		input: { path: z.string().max(1000).default("").describe("A folder, or empty for the top"), ref: version.optional() },
		route: `GET ${REPO}/contents/{path**}`,
		params: ["path"],
		show: (answer) => {
			if (!Array.isArray(answer)) throw new SafeError("That is a file, not a folder.");
			return { items: answer.map((item: any) => pick(item, ["name", "path", "type", "size"])) };
		},
	}),
	read_file: look({
		marks: ["CODE"],
		title: "Read a file",
		description: "What's in one text file of up to 1 MB.",
		input: { path: z.string().min(1).max(1000), ref: version.optional() },
		route: `GET ${REPO}/contents/{path**}`,
		params: ["path"],
		show: (answer) => {
			if (answer?.type !== "file" || answer.encoding !== "base64") throw new SafeError("That isn't a file of up to 1 MB.");
			let text: string;
			try {
				text = new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(atob(answer.content.replace(/\s/g, "")), (c) => c.charCodeAt(0)));
			} catch {
				throw new SafeError("That isn't a text file.");
			}
			return { path: answer.path, size: answer.size, text: text.slice(0, MAX_CODE), ...(text.length > MAX_CODE ? { cut_short: true } : {}) };
		},
	}),
};
