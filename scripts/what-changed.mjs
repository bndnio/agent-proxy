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

const SERVICES = "src/services/";
const has = (sha, path) => git("ls-tree", "--name-only", sha, "--", path).trim() !== "";
/** The folders in src/services at a commit. Each one is a service, listed from Git so that none can be left out by name. */
const services = (sha) => git("ls-tree", "-d", "--name-only", sha, "--", SERVICES).split("\n").filter(Boolean).map((path) => path.slice(SERVICES.length));

/** What a file exports at a commit. It has to stand alone: one that needs another file stops the checks. */
async function exportsAt(sha, path) {
	const file = join(mkdtempSync(join(tmpdir(), "settings-")), "settings.ts");
	writeFileSync(file, git("show", `${sha}:${path}`));
	return import(pathToFileURL(file).href);
}

/**
 * Every setting at a commit, as "solidtime / create_time_entry" = "false", from each service's permissions.ts.
 * Where an action is in the file is left out, so moving it isn't shown as a new action.
 */
async function settingsAt(sha) {
	const permissions = {};
	let owner;
	if (!has(sha, "src/services")) {
		// Until December 31, 2026 everything was in one file. Never read once there are services, or it could hide theirs.
		owner = await exportsAt(sha, "permissions.ts");
		Object.assign(permissions, owner.PERMISSIONS);
	} else {
		owner = await exportsAt(sha, "src/owner.ts");
		for (const service of services(sha)) {
			const path = `${SERVICES}${service}/permissions.ts`;
			if (!has(sha, path)) throw new Error(`${path} is missing, so this can't show what ${service} would allow.`);
			permissions[service] = (await exportsAt(sha, path)).PERMISSIONS;
			if (typeof permissions[service]?.enabled !== "boolean") throw new Error(`${path} has no PERMISSIONS that can be read.`);
		}
	}
	const found = new Map();
	const walk = (value, path) => {
		if (value !== null && typeof value === "object") for (const key of Object.keys(value)) walk(value[key], [...path, key]);
		else {
			const key = (typeof value === "boolean" ? [path[0], path.at(-1)] : path).join(" / ");
			if (found.has(key)) throw new Error(`${key} is set twice, so this can't show which one counts.`);
			found.set(key, JSON.stringify(value));
		}
	};
	walk({ ...permissions, "Who may sign in": owner.OWNER_GITHUB_ID, "Where sign-ins go": owner.ALLOWED_REDIRECT_URIS }, []);
	return found;
}

/** What each permissions.ts says about its actions, from the comment behind each one. */
function notesAt(sha) {
	const notes = new Map();
	for (const service of services(sha)) {
		for (const line of git("show", `${sha}:${SERVICES}${service}/permissions.ts`).split("\n")) {
			const [, name, note] = line.match(/^\t{4}(\w+): (?:true|false),\s*\/\/ (.*)$/) ?? [];
			if (name) notes.set(`${service} / ${name}`, note);
		}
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

// New switches that start off allow nothing, so they come last and folded in. Everything else is shown.
const newAndOff = changed.filter((key) => !before.has(key) && after.get(key) === "false");
const real = changed.filter((key) => !newAndOff.includes(key));
const notes = notesAt(head);

const out = [];
if (!base) out.push("# First deployment: read all the permissions");
else if (real.length) out.push(`# ⚠️ Permissions change: ${real.length}`);
else out.push("# The permissions stay the same");
if (real.length) {
	out.push("", "| Setting | Now | After you approve | What it is |", "|---|---|---|---|");
	for (const key of real) out.push(`| ${clean(key)} | ${say(before.get(key))} | **${say(after.get(key))}** | ${clean(notes.get(key) ?? "")} |`);
}
if (newAndOff.length) {
	out.push("", `<details><summary>${newAndOff.length} new switches, all off</summary>`, "");
	for (const key of newAndOff) out.push(`- ${clean(key)}${notes.has(key) ? `: ${clean(notes.get(key))}` : ""}`);
	out.push("", "</details>");
}
if (files.length) {
	out.push("", "## Files that change", "");
	out.push("The code enforces the permissions, so any change can matter just as much.", "");
	for (const file of files) out.push(`- \`${clean(file)}\``);
}
out.push("", "This summary is made by code in this repository, so a bad change could also change what it says. GitHub's own comparison can't be changed that way:");
out.push(base ? `https://github.com/${repo}/compare/${base}...${head}` : `https://github.com/${repo}/tree/${head}`);
console.log(out.join("\n"));
