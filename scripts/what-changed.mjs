// Writes the summary the owner reads before approving: what changes for agents, first and in plain words.
// It compares with the version that was last deployed, not with the last commit.
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const git = (...args) => execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
const { GITHUB_REPOSITORY: repo, GH_TOKEN: token, HEAD_SHA: head = "HEAD" } = process.env;

async function lastDeployed() {
	if (process.env.BASE_SHA) return process.env.BASE_SHA; // for trying this out locally
	const ask = async (path) => {
		const answer = await fetch(`https://api.github.com/repos/${repo}/${path}`, {
			headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" },
		});
		if (!answer.ok) throw new Error(`GitHub answered ${answer.status}`);
		return answer.json();
	};
	for (const deployment of await ask("deployments?environment=production&per_page=50")) {
		const statuses = await ask(`deployments/${deployment.id}/statuses?per_page=50`);
		if (statuses.some((status) => status.state === "success")) return deployment.sha;
	}
	return null;
}

/**
 * Every setting in permissions.ts at a commit, as "solidtime / create_time_entry" = "false".
 * An action's group is left out of its name, so moving it to another group isn't shown as a new action.
 */
async function settingsAt(sha) {
	let source;
	try {
		source = git("show", `${sha}:permissions.ts`);
	} catch {
		return new Map(); // the file isn't in that version
	}
	const file = join(mkdtempSync(join(tmpdir(), "permissions-")), "permissions.ts");
	writeFileSync(file, source);
	const { PERMISSIONS, OWNER_GITHUB_ID, ALLOWED_REDIRECT_URIS } = await import(pathToFileURL(file).href);
	const found = new Map();
	const walk = (value, path) => {
		if (value !== null && typeof value === "object") for (const key of Object.keys(value)) walk(value[key], [...path, key]);
		else found.set((typeof value === "boolean" && path.length === 3 ? [path[0], path[2]] : path).join(" / "), JSON.stringify(value));
	};
	walk({ ...PERMISSIONS, "Who may sign in": OWNER_GITHUB_ID, "Where sign-ins go": ALLOWED_REDIRECT_URIS }, []);
	return found;
}

/** What permissions.ts says about each action, from the comment behind it. */
function notesAt(sha) {
	const notes = new Map();
	let app;
	for (const line of git("show", `${sha}:permissions.ts`).split("\n")) {
		app = line.match(/^\t(\w+): \{$/)?.[1] ?? app;
		const [, name, note] = line.match(/^\t\t\t(\w+): (?:true|false),\s*\/\/ (.*)$/) ?? [];
		if (name) notes.set(`${app} / ${name}`, note);
	}
	return notes;
}

const clean = (text) => String(text).replace(/[`|<>\r\n]/g, " ").slice(0, 200);
const words = { true: "allowed", false: "refused" };
const say = (value) => (value === undefined ? "not listed" : (words[value] ?? clean(value)));

const base = await lastDeployed();
const before = base ? await settingsAt(base) : new Map();
const after = await settingsAt(head);
const changed = [...new Set([...before.keys(), ...after.keys()])].filter((key) => before.get(key) !== after.get(key));
const files = base ? git("diff", "--name-only", base, head, "--").split("\n").filter(Boolean) : [];
const others = files.filter((file) => file !== "permissions.ts");

// New switches that start off allow nothing, so they come last and folded in. Everything else is shown.
const newAndOff = changed.filter((key) => !before.has(key) && after.get(key) === "false");
const real = changed.filter((key) => !newAndOff.includes(key));
const notes = notesAt(head);

const out = [];
if (!base) out.push("# First deployment: read all the permissions");
else if (real.length) out.push(`# ⚠️ Permissions change: ${real.length}`);
else out.push("# What agents may do stays the same");
if (real.length) {
	out.push("", "| Setting | Now | After you approve | What it is |", "|---|---|---|---|");
	for (const key of real) out.push(`| ${clean(key)} | ${say(before.get(key))} | **${say(after.get(key))}** | ${clean(notes.get(key) ?? "")} |`);
}
if (newAndOff.length) {
	out.push("", `<details><summary>${newAndOff.length} new switches, all off</summary>`, "");
	for (const key of newAndOff) out.push(`- ${clean(key)}${notes.has(key) ? `: ${clean(notes.get(key))}` : ""}`);
	out.push("", "</details>");
}
if (others.length) {
	out.push("", "## Other files that change", "");
	out.push("The code enforces the permissions, so a change here can matter just as much.", "");
	for (const file of others) out.push(`- \`${clean(file)}\``);
}
out.push("", "This summary is made by code in this repository, so a bad change could also change what it says. GitHub's own comparison can't be changed that way:");
out.push(base ? `https://github.com/${repo}/compare/${base}...${head}` : `https://github.com/${repo}/tree/${head}`);
console.log(out.join("\n"));
