/**
 * WHAT AGENTS MAY DO. All the limits are in this one file, one section per app.
 * This is the outer limit for every agent. The owner's page divides it between them, and can't go past it.
 *
 *   true  = allowed
 *   false = refused: nothing is sent to the app, and Claude doesn't see the action
 *
 * Each app's actions are sorted by what they are about, such as time or invoices.
 * Inside that, reading comes first, and each further level is allowed separately:
 *
 *   read    only looks
 *   write   adds or changes something
 *   delete  deletes or removes something. None of it can be undone
 *   share   reaches other people, or makes a link that works without signing in
 *   admin   manages the account, the team, the settings or the plan
 *
 * Words in capitals are a reason to stop and think before you allow something:
 *
 *   OTHERS     shows or changes other people's work or details
 *   PRIVATE    shows or changes addresses, email, tax or bank details
 *   CODE       returns code
 *   EMAILS     sends someone an email
 *   PUBLIC     anyone with the link can see it
 *   MONEY      changes rates, amounts, invoices or billing
 *   KEYS       is about solidtime's own keys, this proxy's included
 *   PERMANENT  can't be undone, like everything under delete
 *
 * Anything not listed has no code behind it and can't be done at all.
 * A change here does nothing until the owner approves the deployment on GitHub.
 */
export const PERMISSIONS = {
	// A solidtime key can do everything your account can. These are the actions it covers.
	solidtime: {
		enabled: true, // false switches the whole app off
		actions: {
			// Your own time, never anyone else's
			time: {
				read: {
					list_time_entries: true,  // your own time entries
					summarize_time: true,     // totals of your own time
					get_running_timer: true,  // the timer that is running now
					get_dashboard: false,     // solidtime's charts of your own time
				},
				write: {
					create_time_entry: true,    // add your own time
					start_timer: false,         // start your timer now
					stop_timer: false,          // stop your timer now
					update_time_entry: false,   // change one of your own entries
					update_time_entries: false, // change up to 50 of your own at once
				},
				delete: {
					delete_time_entries: false, // your own, up to 50 at once
				},
				share: {
					export_time_entries: false, // your own time
					export_time_totals: false,  // your own time, added up
				},
			},

			// Projects, clients, tasks and tags. Deleting works only when nothing uses it
			projects: {
				read: {
					list_projects: true,  // project names, clients and rates
					get_project: false,   // one project
					list_clients: true,   // client names
					list_tasks: true,     // task names
					list_tags: true,      // tag names
				},
				write: {
					create_project: false,
					update_project: false,      // anything but its rate
					change_project_rate: false, // MONEY, PERMANENT. Also changes the project's past time
					create_client: false,
					update_client: false,
					create_task: false,
					update_task: false,
					create_tag: false,
					update_tag: false,
				},
				delete: {
					delete_project: false,
					delete_client: false,
					delete_task: false,
					delete_tag: false,
				},
			},

			// Invoices
			invoices: {
				read: {
					list_invoices: true,            // references, dates and status
					get_invoice: true,              // one invoice's lines, without addresses, tax or bank details
					get_full_invoice: false,        // PRIVATE. One invoice with addresses, tax, bank details and notes
					list_invoice_recipients: false, // PRIVATE. Who invoices go to, with their details
					get_invoice_recipient: false,   // PRIVATE. One of them
					get_invoice_settings: false,    // PRIVATE. Your seller details for new invoices
				},
				write: {
					create_draft_invoice: true,      // MONEY. A draft, for you to check and send in solidtime
					copy_invoice: false,             // MONEY. A new one from an earlier one
					update_invoice: false,           // MONEY. Also after it was sent
					set_invoice_status: false,       // MONEY. Draft, sent, paid or cancelled
					create_invoice_recipient: false, // PRIVATE
					update_invoice_recipient: false, // PRIVATE
					copy_invoice_recipient: false,   // PRIVATE
				},
				delete: {
					delete_invoice: false,           // MONEY
					delete_invoice_recipient: false,
				},
				share: {
					download_invoice: false,   // PRIVATE. A PDF
					download_e_invoice: false, // PRIVATE
				},
				admin: {
					change_invoice_seller: false,   // PRIVATE, MONEY. Who an invoice is from, and the bank account to pay
					update_invoice_settings: false, // PRIVATE, MONEY. Your seller details for new invoices
				},
			},

			// Saved reports
			reports: {
				read: {
					list_reports: false, // saved reports, without their public links
					get_report: false,   // what one saved report covers
				},
				write: {
					create_report: false,      // of your own time
					create_team_report: false, // OTHERS. Of everyone's time
					update_report: false,      // its name or description
				},
				delete: {
					delete_report: false,
				},
				share: {
					share_report: false,        // OTHERS, PUBLIC. Show a saved report to anyone with the link
					stop_sharing_report: false, // take that link away
				},
			},

			// Goals
			goals: {
				read: {
					list_goals: false, // OTHERS. Yours, and the organization's
					get_goal: false,   // OTHERS. One goal
				},
				write: {
					create_goal: false,
					update_goal: false,
				},
				delete: {
					delete_goal: false,
				},
			},

			// The team's time. Everyone's, yours included
			team_time: {
				read: {
					list_team_time_entries: false, // OTHERS. Everyone's time entries
					summarize_team_time: false,    // OTHERS. Totals of everyone's time
					get_team_activity: false,      // OTHERS. Who worked on what most recently
				},
				write: {
					create_team_time_entry: false,   // OTHERS. Add time for a member
					update_team_time_entries: false, // OTHERS. Change anyone's time, up to 50 at once
				},
				delete: {
					delete_team_time_entries: false, // OTHERS. Anyone's, up to 50 at once
				},
				share: {
					export_team_time_entries: false, // OTHERS. Everyone's time
					export_team_time_totals: false,  // OTHERS. Everyone's time, added up
				},
			},

			// Members and invitations
			members: {
				read: {
					list_members: false,         // OTHERS, PRIVATE. Names, emails, roles and rates
					list_project_members: false, // OTHERS. Who is on a project, and their rate
					list_invitations: false,     // OTHERS, PRIVATE. Open invitations
				},
				write: {
					add_project_member: false,         // OTHERS
					change_project_member_rate: false, // OTHERS, MONEY, PERMANENT. Also changes their past time there
				},
				delete: {
					remove_project_member: false,        // OTHERS
					remove_invitation: false,            // OTHERS
					remove_member: false,                // OTHERS. Only someone without time
					remove_member_and_their_time: false, // OTHERS. Someone and all their time
				},
				share: {
					invite_member: false,      // OTHERS, EMAILS. Email someone an invitation
					resend_invitation: false,  // OTHERS, EMAILS
					invite_placeholder: false, // OTHERS, EMAILS
				},
				admin: {
					change_member_rate: false,      // OTHERS, MONEY, PERMANENT. Also changes their past time
					change_member_role: false,      // OTHERS
					make_member_placeholder: false, // OTHERS, PERMANENT. Takes their access away
					merge_placeholder: false,       // OTHERS, PERMANENT. Moves a placeholder's time to a member
					transfer_ownership: false,      // OTHERS, PERMANENT. Make someone else the owner
				},
			},

			// Your account and keys. Stopping the proxy's own key cuts it off from solidtime
			account: {
				read: {
					get_account: true,    // time zone, organization name and currency
					get_profile: false,   // PRIVATE. Your name and email address
					list_api_keys: false, // KEYS. Names and dates of your keys, never the keys
				},
				delete: {
					revoke_api_key: false, // KEYS
					delete_api_key: false, // KEYS
				},
				admin: {
					update_profile: false,            // your name, time zone and reminders
					change_email: false,              // PRIVATE, EMAILS. The address you sign in with
					cancel_email_change: false,
					resend_email_confirmation: false, // EMAILS
				},
			},

			// The organization and its plan
			organization: {
				read: {
					get_organization: false,   // the organization's settings and rate
					list_organizations: false, // organizations you belong to
					list_currencies: false,
					list_countries: false,
					list_time_zones: false,
				},
				admin: {
					update_organization: false,      // name, currency, formats, what employees see
					change_organization_rate: false, // MONEY, PERMANENT. Also changes past time
					switch_organization: false,      // which one solidtime opens
					create_organization: false,
					cancel_trial: false,             // MONEY, PERMANENT. Moves to the free plan right away
				},
			},

			// Imports and exports
			files: {
				read: {
					list_importers: false, // kinds of file that can be imported
					list_imports: false,   // earlier imports
					get_import: false,     // how one import went
					list_exports: false,   // earlier full exports
					get_export: false,     // whether one is ready
				},
				write: {
					start_import: false, // OTHERS, PERMANENT. Add everything in a file
				},
				share: {
					start_export: false,    // OTHERS, PRIVATE. A file of the whole organization
					download_export: false, // OTHERS, PRIVATE. The link to that file
				},
			},
		},

		// Fill in "organization" only if the solidtime login belongs to more than one.
		settings: { organization: "" },
	},

	// Your own GitHub account. The token is read-only, so there is nothing here but reading.
	// It decides which private repositories are included. Any token can also read public ones.
	github: {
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
	},

	// One GitHub organization, which needs a token of its own. Does nothing until that token is added.
	github_org: {
		enabled: true,
		actions: {
			// Commits
			commits: {
				read: {
					list_my_commits: true, // the same, for your commits in that organization
				},
			},
		},
		settings: {},
	},
} as const satisfies Permissions;

/** The one GitHub account that may sign in, by its number. A user name can change hands, a number can't. */
export const OWNER_GITHUB_ID: number = 11308382;

/** Sign-ins are only handed back to these addresses. This one is Claude. */
export const ALLOWED_REDIRECT_URIS: readonly string[] = ["https://claude.ai/api/mcp/auth_callback"];

/** The switches for one area. Each level is allowed on its own: write doesn't include read. */
export type AreaPermissions = Partial<Record<"read" | "write" | "delete" | "share" | "admin", Record<string, boolean>>>;
export interface AppPermissions {
	enabled: boolean;
	actions: Record<string, AreaPermissions>;
	settings: Record<string, string>;
}
export type Permissions = Record<string, AppPermissions>;
