/**
 * WHAT AGENTS MAY DO IN YOUR GITHUB ACCOUNT. This is the outer limit for every agent.
 * The owner's page divides it between them, and can't go past it.
 *
 * The token is read-only, so there is nothing here but reading. It decides which private
 * repositories are included. Any token can also read public ones.
 *
 *   true  = allowed
 *   false = refused: nothing is sent, and agents don't see the action
 *
 * Words in capitals are a reason to stop and think before you allow something:
 *
 *   OTHERS     shows or changes other people's work or details
 *   CODE       returns code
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
				list_my_commits: true,    // your own: repository, branch, time and message, never code
				list_all_commits: false,  // OTHERS. Author, time and message
				list_commit_files: false, // OTHERS. Which files a commit changed
				read_commit: false,       // OTHERS, CODE. The lines a commit changed
				compare_branches: false,  // OTHERS. Commits and file names that differ
				read_comparison: false,   // OTHERS, CODE. The lines that differ
			},
		},

		// Repositories
		repositories: {
			read: {
				list_repositories: false, // names, descriptions and last push
				get_repository: false,    // one repository's description and dates
				list_languages: false,
				list_branches: false,
				list_tags: false,
				list_releases: false,     // with their notes
				list_dependencies: false, // packages it uses
			},
		},

		// Files and code
		files: {
			read: {
				list_files: false, // file and folder names
				read_file: false,  // CODE. What's in a file
			},
		},

		// People
		people: {
			read: {
				list_contributors: false,    // OTHERS. Who committed, and how often
				list_collaborators: false,   // OTHERS. Who has access
				list_activity: false,        // OTHERS. Who pushed, and when
				list_commit_comments: false, // OTHERS
			},
		},
	},
	settings: {},
} as const satisfies Permissions;
