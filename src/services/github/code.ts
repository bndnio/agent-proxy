/** Shows the files that a commit changed, with or without their lines. */
import { pick } from "./shared";

export const MAX_CODE = 200_000; // characters of code in one answer

const FILE = ["filename", "previous_filename", "status", "additions", "deletions"];
export const fileNames = (list: any[] = []) => list.map((file) => pick(file, FILE));
/** The changed lines of each file, up to MAX_CODE in all. */
export const code = (list: any[] = []) => {
	let left = MAX_CODE;
	return list.map((file) => {
		const patch: string = file.patch ?? "";
		const shown = patch.slice(0, left);
		left -= shown.length;
		return { ...pick(file, FILE), changes: shown, ...(shown.length < patch.length ? { cut_short: true } : {}), ...(file.patch ? {} : { note: "GitHub shows no lines for this file." }) };
	});
};
