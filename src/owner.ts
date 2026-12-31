/** Whose proxy this is: who may sign in, and where sign-ins may go. */

/** The one GitHub account that may sign in, by its number. A user name can change hands, a number can't. */
export const OWNER_GITHUB_ID: number = 11308382;

/** Sign-ins are only handed back to these addresses. This one is Claude. */
export const ALLOWED_REDIRECT_URIS: readonly string[] = ["https://claude.ai/api/mcp/auth_callback"];

export function isOwner(githubId: unknown, owner: number = OWNER_GITHUB_ID): boolean {
	return Number.isSafeInteger(owner) && owner > 0 && githubId === owner;
}
