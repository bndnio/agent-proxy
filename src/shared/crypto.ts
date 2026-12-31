/** Fingerprints (SHA-256), random IDs, and the text form both are written in. */
import { SafeError } from "./errors";

export function toBase64Url(bytes: ArrayBuffer | Uint8Array): string {
	return btoa(String.fromCharCode(...new Uint8Array(bytes as ArrayBuffer))).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}
export function fromBase64Url(text: unknown): Uint8Array<ArrayBuffer> {
	if (typeof text !== "string" || text.length > 10_000 || !/^[A-Za-z0-9_-]+$/.test(text)) throw new SafeError("That can't be read.");
	return Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));
}
export const sha256 = async (data: string | Uint8Array<ArrayBuffer>) =>
	new Uint8Array(await crypto.subtle.digest("SHA-256", typeof data === "string" ? new TextEncoder().encode(data) : data));
export const hash = async (text: string) => toBase64Url(await sha256(text));
export const random = (bytes = 32) => toBase64Url(crypto.getRandomValues(new Uint8Array(bytes)));
