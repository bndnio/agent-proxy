/** An error whose message is safe to show to an agent. */
export class SafeError extends Error {
	constructor(
		message: string,
		readonly status?: number,
	) {
		super(message);
	}
}
