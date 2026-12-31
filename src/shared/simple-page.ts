/** The plain pages around signing in. The owner's page is panel/page.html. */

export const escape = (value: string) => value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

export function page(title: string, body: string, status = 200, headers = new Headers()): Response {
	headers.set("Content-Type", "text/html; charset=utf-8");
	headers.set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'");
	headers.set("X-Frame-Options", "DENY");
	headers.set("Referrer-Policy", "same-origin"); // "no-referrer" would hide which page a form was sent from
	headers.set("Cache-Control", "no-store");
	return new Response(
		`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style>:root{color-scheme:light dark}body{font:17px/1.5 system-ui;max-width:30rem;margin:15vh auto 0;padding:0 1.25rem}button{font:inherit;padding:.7rem 1.1rem;border-radius:.6rem;border:1px solid currentColor;background:CanvasText;color:Canvas}.quiet{background:none;color:inherit}label{display:block;margin:0 0 1rem}small{display:block;margin-left:1.6rem;opacity:.75}input[name=name]{display:block;font:inherit;width:100%;box-sizing:border-box;padding:.5rem;margin-top:.3rem}</style>
<h1>${title}</h1>${body}</html>`,
		{ status, headers },
	);
}
