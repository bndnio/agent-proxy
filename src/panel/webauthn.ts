/**
 * Checks passkeys, following the WebAuthn standard. A passkey answer proves that the owner touched
 * their own device, for one question, on this page. An agent that drives a browser can't give it.
 */
import { fromBase64Url, sha256 } from "../shared/crypto";
import { SafeError } from "../shared/errors";

const ES256 = -7;
const RS256 = -257;
export interface Passkey {
	id: string;
	/** The public half only, as the browser gives it (SPKI). */
	publicKey: string;
	alg: number;
	counter: number;
}
export interface Expected {
	challenge: string;
	origin: string;
	host: string;
}
export interface NewPasskey {
	id: string;
	publicKey: string;
	alg: number;
	clientData: string;
	authenticatorData: string;
}
export interface Proof {
	id: string;
	clientData: string;
	authenticatorData: string;
	signature: string;
}

const wrong = () => new SafeError("That passkey answer isn't valid.");
const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((byte, i) => byte === b[i]);

/** The parts that a new passkey and an answer have in common. Returns the counter. */
async function checkCommon(type: string, clientData: Uint8Array<ArrayBuffer>, data: Uint8Array, expected: Expected): Promise<number> {
	let client: any;
	try {
		client = JSON.parse(new TextDecoder().decode(clientData));
	} catch {
		throw wrong();
	}
	if (client?.type !== type || client.challenge !== expected.challenge || client.origin !== expected.origin || client.crossOrigin === true) throw wrong();
	if (data.length < 37 || !same(data.subarray(0, 32), await sha256(expected.host))) throw wrong();
	const flags = data[32]!;
	if ((flags & 0x01) === 0 || (flags & 0x04) === 0) throw wrong(); // present, and verified by face, finger or PIN
	return new DataView(data.buffer, data.byteOffset).getUint32(33);
}

const importKey = (publicKey: string, alg: number) => {
	if (alg === ES256) return crypto.subtle.importKey("spki", fromBase64Url(publicKey), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
	if (alg === RS256) return crypto.subtle.importKey("spki", fromBase64Url(publicKey), { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
	throw new SafeError("This kind of passkey isn't supported.");
};

/** Checks a passkey that was just made. */
export async function checkNewPasskey(made: NewPasskey, expected: Expected): Promise<Passkey> {
	const data = fromBase64Url(made.authenticatorData);
	const counter = await checkCommon("webauthn.create", fromBase64Url(made.clientData), data, expected);
	if ((data[32]! & 0x40) === 0 || data.length < 55) throw wrong();
	const length = new DataView(data.buffer).getUint16(53);
	if (length === 0 || !same(data.subarray(55, 55 + length), fromBase64Url(made.id))) throw wrong();
	await importKey(made.publicKey, made.alg).catch(() => {
		throw wrong();
	});
	return { id: made.id, publicKey: made.publicKey, alg: made.alg, counter };
}

/** Checks an answer from a known passkey. Returns its new counter. */
export async function checkProof(proof: Proof, passkey: Passkey, expected: Expected): Promise<number> {
	const clientData = fromBase64Url(proof.clientData);
	const data = fromBase64Url(proof.authenticatorData);
	const counter = await checkCommon("webauthn.get", clientData, data, expected);
	const signed = new Uint8Array([...data, ...(await sha256(clientData))]);
	const signature = fromBase64Url(proof.signature);
	const key = await importKey(passkey.publicKey, passkey.alg);
	const good =
		passkey.alg === ES256
			? await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, fromDer(signature), signed)
			: await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, signature, signed);
	if (!good) throw wrong();
	// A counter that doesn't rise means a copied device. Passkeys that sync between devices always send 0.
	if ((counter !== 0 || passkey.counter !== 0) && counter <= passkey.counter) throw wrong();
	return counter;
}

/** Passkeys send ECDSA signatures as DER: 30 length 02 length r 02 length s. Web Crypto wants r and s, 32 bytes each. */
function fromDer(der: Uint8Array): Uint8Array<ArrayBuffer> {
	const out = new Uint8Array(64);
	if (der[0] !== 0x30 || der[1] !== der.length - 2) throw wrong();
	let at = 2;
	for (const end of [32, 64]) {
		const length = der[at + 1]!;
		if (der[at] !== 0x02 || !(length >= 1 && length <= 33) || at + 2 + length > der.length) throw wrong();
		let part = der.subarray(at + 2, at + 2 + length);
		if (part.length === 33) {
			if (part[0] !== 0) throw wrong();
			part = part.subarray(1);
		}
		out.set(part, end - part.length);
		at += 2 + length;
	}
	if (at !== der.length) throw wrong();
	return out;
}
