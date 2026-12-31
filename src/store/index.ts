/**
 * Everything the proxy remembers: who may connect, what each connection may do, and what happened.
 * One small database that is read on every request from an agent, so a change counts from the next request.
 *
 * It can only divide up what the permissions in the code allow. It never holds a service's key, or an
 * agent's key: only a fingerprint (SHA-256) of the agent's.
 *
 * This file lists what can be asked of it. Each kind of thing it keeps has a file of its own.
 */
import { DurableObject } from "cloudflare:workers";
import type { Env } from "../env";
import { allowedInCode, type Reason } from "../gate/permission";
import type { NewPasskey } from "../panel/webauthn";
import { SERVICES } from "../services";
import { SafeError } from "../shared/errors";
import { Activity } from "./activity";
import { type Change, Changes } from "./changes";
import { Connections } from "./connections";
import { Database } from "./database";
import { Once } from "./once";
import { type Answered, type Page, Passkeys } from "./passkeys";
import { Sessions } from "./sessions";

export type { Change } from "./changes";
export { FIRST, KEY_FORM } from "./connections";

/** There is one, for the whole proxy. */
export const store = (env: Env) => env.CONTROL.get(env.CONTROL.idFromName("control"));

/** Every action that the permissions in the code allow, as "service/operation". */
const allAllowed = () => new Set(SERVICES.flatMap((service) => Object.keys(service.operations).filter((name) => allowedInCode(service, name)).map((name) => `${service.id}/${name}`)));

/** Cloudflare ties the stored data to this class's name, and to the name "control" above. Neither can change. */
export class Control extends DurableObject<Env> {
	private db = new Database(this.ctx.storage);
	private kept = new Once(this.db);
	private log = new Activity(this.db);
	private sessions = new Sessions(this.db);
	private connections = new Connections(this.db, this.log);
	private passkeys = new Passkeys(this.db, this.kept, this.log);
	private allowed = allAllowed();
	private changes = new Changes(this.db, this.connections, this.passkeys, this.allowed, new Set(SERVICES.map(({ id }) => id)));

	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		this.db.together(() => this.connections.matchCode(this.allowed));
	}

	// ---- For agents ----

	/** What a connection may do right now, or null when it was revoked, has ended or never existed. */
	open(id: string) {
		return this.connections.open(id);
	}
	/** Which connection a key belongs to, by the key's fingerprint. */
	holder(keyHash: string) {
		return this.connections.holder(keyHash);
	}
	/** Notes the action and how it ended. Never what was read or written. */
	record(id: string, action: string, outcome: "ok" | "failed" | Reason) {
		this.log.note(id, action, outcome);
		this.connections.used(id);
		this.log.tidy();
	}

	// ---- For signing in ----

	/** Connections that sign in, for the owner to choose from. */
	signInChoices() {
		return this.connections.signInChoices();
	}
	/** Keeps something for ten minutes, to be taken once by whoever has the ID. */
	hold(about: string) {
		return this.kept.hold(about);
	}
	take(id: string) {
		return this.kept.take(id);
	}
	/** Ties a finished sign-in to a connection: one that exists, or a new one with nothing switched on. */
	signedIn(choice: { id: string } | { name: string }) {
		return this.connections.signedIn(choice);
	}

	// ---- For the owner's page ----

	startSession(githubId: number) {
		return this.sessions.start(githubId);
	}
	session(fingerprint: string) {
		return this.sessions.whose(fingerprint);
	}
	endSession(fingerprint: string) {
		this.sessions.end(fingerprint);
	}
	state() {
		return { connections: this.connections.list(), passkeys: this.passkeys.list() };
	}
	activity(which: { connection?: string; kind?: string; before?: number }) {
		return this.log.list(which);
	}
	/** Says whether a change needs the passkey, and if so gives the question for it. */
	prepare(wanted: Change) {
		return answer(() => this.changes.prepare(wanted));
	}
	apply(wanted: Change, proof: Answered | null, page: Page) {
		return answer(() => this.changes.apply(wanted, proof, page));
	}
	startPasskey(codeHash: string) {
		return answer(async () => this.passkeys.startAdding(codeHash));
	}
	finishPasskey(codeHash: string, challenge: string, made: NewPasskey, page: Page) {
		return answer(() => this.passkeys.finishAdding(codeHash, challenge, made, page));
	}
}

/** Errors lose their type on the way out of a Durable Object, so they travel as values. */
export type Answer<T> = { ok: true; value: T } | { ok: false; message: string; status: number };
async function answer<T>(work: () => Promise<T>): Promise<Answer<T>> {
	try {
		return { ok: true, value: await work() };
	} catch (error) {
		if (error instanceof SafeError) return { ok: false, message: error.message, status: error.status ?? 400 };
		console.error("store failed");
		return { ok: false, message: "Something went wrong. Nothing was changed.", status: 500 };
	}
}
