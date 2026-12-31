/**
 * WHAT AGENTS MAY DO IN ONE GITHUB ORGANIZATION. This is the outer limit for every agent.
 * The owner's page divides it between them, and can't go past it.
 *
 * It needs a token of its own, and does nothing until that token is added.
 *
 *   true  = allowed
 *   false = refused: nothing is sent, and agents don't see the action
 *
 * Anything not listed has no code behind it and can't be done at all.
 * A change here does nothing until the owner approves the deployment on GitHub.
 */
import type { Permissions } from "../service";

export const PERMISSIONS = {
	enabled: true,
	actions: {
		// Commits
		commits: {
			read: {
				list_my_commits: true, // your own there: repository, branch, time and message, never code
			},
		},
	},
	settings: {},
} as const satisfies Permissions;
