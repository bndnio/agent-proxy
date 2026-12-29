import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { ZodError } from "zod";
import { APPS } from "./apps";
import type { Control } from "./control";
import { Refused, runOperation, whyNot } from "./gate";
import { type Access, type Env, MARKS, type Operation, SafeError } from "./types";

const ABOUT =
	"The owner chooses what is listed here. These apps can do more, but the owner has switched the rest off. " +
	"If something you're asked for isn't listed, say that it's switched off or not available in this proxy, and don't look for a way around it.";

/** Tells the agent what to watch out for, from the level and marks. */
function describe({ description, level, marks = [] }: Operation<any>): string {
	const warnings = [...(level === "delete" ? ["deletes or removes for good"] : []), ...marks.map((mark) => MARKS[mark])];
	if (level === "read" || warnings.length === 0) return description;
	return `${description} Check with the owner before calling this. It ${warnings.join("; ")}.`;
}

/** Notes an action and how it ended, for the owner's page. */
export type Recorder = (action: string, outcome: Parameters<Control["record"]>[2]) => void;

/** Actions that aren't allowed aren't listed, so calling one never reaches the code below. This notes the attempt. */
export function noteRefusals(body: string, access: Access, record: Recorder) {
	let messages: any;
	try {
		messages = [JSON.parse(body)].flat();
	} catch {
		return;
	}
	for (const message of messages.slice(0, 20)) {
		if (message?.method !== "tools/call") continue;
		for (const app of APPS) {
			const name = String(message.params?.name ?? "");
			const operation = name.startsWith(`${app.id}_`) ? name.slice(app.id.length + 1) : "";
			if (!Object.hasOwn(app.operations, operation)) continue;
			const reason = whyNot(app, operation, access);
			if (reason) record(`${app.id}/${operation}`, reason);
		}
	}
}

export function mcpHandler(env: Env, access: Access, record: Recorder) {
	return createMcpHandler(() => {
		const server = new McpServer({ name: "agent-proxy", version: "1.0.0" }, { instructions: ABOUT });
		let listed = 0;
		for (const app of APPS) {
			for (const [name, operation] of Object.entries(app.operations)) {
				// Only what is allowed is listed. runOperation checks the permission again on every call.
				if (whyNot(app, name, access) !== null) continue;
				listed++;
				server.registerTool(
					`${app.id}_${name}`,
					{
						title: `${app.title}: ${operation.title}`,
						description: describe(operation),
						inputSchema: operation.input,
						annotations: {
							readOnlyHint: operation.level === "read",
							destructiveHint: operation.level === "delete" || operation.marks?.includes("PERMANENT") === true,
							openWorldHint: operation.level === "share",
						},
					},
					async (args: unknown) => {
						const started = Date.now();
						// For the owner's page, and for Cloudflare's Logs tab. Names and outcomes only, never contents.
						const done = (outcome: "ok" | "failed" | "refused") => {
							console.log(JSON.stringify({ app: app.id, operation: name, outcome, ms: Date.now() - started }));
							record(`${app.id}/${name}`, outcome === "refused" ? "code" : outcome);
						};
						try {
							const result = await runOperation(app, name, args, env, access);
							done("ok");
							return { content: [{ type: "text" as const, text: JSON.stringify(result) }] };
						} catch (error) {
							done(error instanceof Refused ? "refused" : "failed");
							return { isError: true, content: [{ type: "text" as const, text: safeMessage(error) }] };
						}
					},
				);
			}
		}
		if (listed === 0) {
			// Without this, a connection with nothing switched on would look broken instead of empty.
			server.server.registerCapabilities({ tools: {} });
			server.server.setRequestHandler("tools/list", () => ({ tools: [] }));
		}
		return server;
	});
}

/** Only messages written in this project are shown. Anything unexpected becomes one fixed line. */
function safeMessage(error: unknown): string {
	if (error instanceof SafeError) return error.message;
	if (error instanceof ZodError) return `Invalid input: ${error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`;
	return "The proxy hit an unexpected error.";
}
