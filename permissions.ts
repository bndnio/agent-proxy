/**
 * WHAT AGENTS MAY DO. All the limits are in this one file, one section per app.
 *
 *   true  = allowed
 *   false = refused by the proxy, and nothing is sent to the app
 *
 * Anything not listed has no code behind it and can't be done at all.
 * A change here does nothing until the owner approves the deployment on GitHub.
 */
export const PERMISSIONS = {
	solidtime: {
		enabled: true, // false switches the whole app off

		// Looking only
		read: {
			get_account: true, //         time zone, organization name and currency
			list_time_entries: true, //   the owner's own time entries
			summarize_time: true, //      totals of the owner's own time
			get_running_timer: true, //   the timer that is running now
			list_projects: true, //       project names, clients and rates
			list_clients: true, //        client names
			list_tasks: true, //          task names
			list_tags: true, //           tag names
			list_invoices: true, //       invoice references, dates and status
			get_invoice: true, //         one invoice's lines, without addresses, tax or bank details
		},

		// Changing something in solidtime. Nothing here can send, edit, mark as paid or delete an invoice.
		change: {
			create_time_entry: false, //    add a time entry
			create_draft_invoice: true, //  make a draft invoice, for the owner to check and send in solidtime
		},

		// Fill in "organization" only if the solidtime login belongs to more than one.
		settings: { organization: "" },
	},

	// The owner's own GitHub account. Its token decides which repositories are included.
	github: {
		enabled: true,
		read: {
			list_my_commits: true, // the owner's own commits: repository, branch, time and message, never code
		},
		change: {},
		settings: {},
	},

	// One GitHub organization, which needs a token of its own. Does nothing until that token is added.
	github_org: {
		enabled: true,
		read: {
			list_my_commits: true, // the same, for the owner's commits in that organization
		},
		change: {},
		settings: {},
	},
} as const satisfies Permissions;

/** The one GitHub account that may sign in, by its number. A user name can change hands, a number can't. */
export const OWNER_GITHUB_ID: number = 11308382;

/** Sign-ins are only handed back to these addresses. This one is Claude. */
export const ALLOWED_REDIRECT_URIS: readonly string[] = ["https://claude.ai/api/mcp/auth_callback"];

export interface AppPermissions {
	enabled: boolean;
	read: Record<string, boolean>;
	change: Record<string, boolean>;
	settings: Record<string, string>;
}
export type Permissions = Record<string, AppPermissions>;
