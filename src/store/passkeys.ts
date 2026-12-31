/** The owner's passkeys, and the questions they answer. The checking itself is in panel/webauthn.ts. */
import { checkNewPasskey, checkProof, type Expected, type NewPasskey, type Passkey, type Proof } from "../panel/webauthn";
import { random } from "../shared/crypto";
import { SafeError } from "../shared/errors";
import type { Activity } from "./activity";
import type { Database } from "./database";
import type { Once } from "./once";

/** The page an answer has to come from. */
export type Page = Omit<Expected, "challenge">;
export type Answered = Proof & { challenge: string };

export class Passkeys {
	constructor(
		private db: Database,
		private once: Once,
		private activity: Activity,
	) {}

	list = () => this.db.all("SELECT id, created FROM passkeys ORDER BY created") as { id: string; created: number }[];

	/** A question that is good for one thing, once. */
	ask(about: string): string {
		const challenge = random();
		this.once.keep(challenge, about);
		return challenge;
	}
	/** Throws unless a known passkey answered the question about exactly this. */
	async check(proof: Answered | null, about: string, page: Page) {
		if (!proof || typeof proof.challenge !== "string" || typeof proof.id !== "string") throw new SafeError("This needs your passkey.", 403);
		// Taken before anything else, so one question never works twice.
		if (this.once.takeKept(proof.challenge) !== about) throw new SafeError("That passkey question has ended. Try again.", 403);
		const row = this.db.first("SELECT id, public_key AS publicKey, alg, counter FROM passkeys WHERE id = ?", proof.id);
		if (!row) throw new SafeError("This page doesn't know that passkey.", 403);
		const counter = await checkProof(proof, row as unknown as Passkey, { ...page, challenge: proof.challenge });
		this.db.run("UPDATE passkeys SET counter = ? WHERE id = ?", counter, proof.id);
	}

	/** A passkey can only be added with a setup code from Cloudflare, and each code works once. */
	startAdding(codeHash: string): { challenge: string; known: string[] } {
		this.checkUnused(codeHash);
		return { challenge: this.ask(`passkey:${codeHash}`), known: this.list().map(({ id }) => id) };
	}
	async finishAdding(codeHash: string, challenge: string, made: NewPasskey, page: Page): Promise<{ id: string }> {
		if (this.once.takeKept(String(challenge)) !== `passkey:${codeHash}`) throw new SafeError("That passkey question has ended. Try again.", 403);
		const passkey = await checkNewPasskey(made, { ...page, challenge });
		return this.db.together(() => {
			this.checkUnused(codeHash);
			if (this.db.first("SELECT id FROM passkeys WHERE id = ?", passkey.id)) throw new SafeError("That passkey is already here.");
			this.db.setFact(`code:${codeHash}`, String(Date.now()));
			this.db.run("INSERT INTO passkeys VALUES (?, ?, ?, ?, ?)", passkey.id, passkey.publicKey, passkey.alg, passkey.counter, Date.now());
			this.activity.note(null, null, "change", { did: "passkey added" });
			return { id: passkey.id };
		});
	}
	private checkUnused(codeHash: string) {
		if (this.db.fact(`code:${codeHash}`)) throw new SafeError("That setup code was already used. Put a new one in Cloudflare.", 403);
	}

	remove(id: string) {
		this.db.run("DELETE FROM passkeys WHERE id = ?", id);
		this.activity.note(null, null, "change", { did: "passkey removed" });
	}
}
