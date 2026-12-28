// Stops the deployment unless GitHub is set to wait for the owner. This catches a setting that was
// missed or switched off. It is not the approval itself: that is GitHub's own setting, outside this code.
import { OWNER_GITHUB_ID } from "../permissions.ts";

const { GITHUB_REPOSITORY: repo, GH_TOKEN: token } = process.env;

export function problems(environment, branches, ownerId) {
	const found = [];
	const rules = environment?.protection_rules ?? [];
	const reviewers = rules.find((rule) => rule.type === "required_reviewers");
	const people = (reviewers?.reviewers ?? []).map((entry) => `${entry.type}:${entry.reviewer?.id}`);
	if (people.length === 0) found.push("Required reviewers is not on, so nothing waits for approval.");
	else if (people.length !== 1 || people[0] !== `User:${ownerId}`) found.push("The owner must be the only required reviewer.");
	if (reviewers?.prevent_self_review) found.push('"Prevent self-review" is on, so the owner could not approve.');
	if (environment?.can_admins_bypass !== false) found.push('"Allow administrators to bypass" is on.');
	const policy = environment?.deployment_branch_policy;
	const onlyMain = policy?.custom_branch_policies === true && branches.length === 1 && branches[0].name === "main" && branches[0].type !== "tag";
	if (!onlyMain) found.push("Deployment branches must be limited to main.");
	return found;
}

async function ask(path) {
	const answer = await fetch(`https://api.github.com/repos/${repo}/environments/production${path}`, {
		headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" },
	});
	if (answer.status === 404) return null;
	if (!answer.ok) throw new Error(`GitHub answered ${answer.status} for the production environment`);
	return answer.json();
}

if (repo) {
	const environment = await ask("");
	const branches = environment?.deployment_branch_policy?.custom_branch_policies ? ((await ask("/deployment-branch-policies"))?.branch_policies ?? []) : [];
	const found = environment ? problems(environment, branches, OWNER_GITHUB_ID) : ["There is no production environment."];
	if (found.length) {
		console.log("The approval is not set up, so nothing is deployed. In Settings > Environments > production:");
		for (const line of found) console.log(`::error::${line}`);
		process.exit(1);
	}
	console.log("GitHub waits for the owner's approval, no one can bypass it, and only main can deploy.");
}
