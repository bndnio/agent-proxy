/** Which connection a request comes from. */
import { isOwner } from "../owner";
import { FIRST } from "../store";

/** What is stored, encrypted, with a sign-in. Never a token of any kind. */
export interface SignedIn {
	githubId: number;
	/** Which connection this sign-in belongs to. Sign-ins from before the page existed have none, and are Claude's. */
	connection?: string;
}
/** An agent that sent a key of its own instead. */
export interface KeyHolder {
	connection: string;
	byKey: true;
}

/** The owner is checked again on every call, so changing the owner cuts off old sign-ins. */
export function connectionOf(props: SignedIn | KeyHolder | undefined): string | null {
	if (props && "byKey" in props) return props.byKey === true ? props.connection : null;
	return isOwner(props?.githubId) ? (props!.connection ?? FIRST) : null;
}
