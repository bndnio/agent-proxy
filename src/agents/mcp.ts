/** The tools an agent sees, one for each action it may use. */
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { ZodError } from "zod";
import type { Env } from "../env";
import { Refused, runOperation } from "../gate";
import { type Access, whyNot } from "../gate/permission";
import { SERVICES } from "../services";
import { MARKS, type Operation } from "../services/service";
import { SafeError } from "../shared/errors";
import type { Control } from "../store";

const ABOUT =
	"The owner chooses what is listed here. These services can do more, but the owner has switched the rest off. " +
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
		for (const service of SERVICES) {
			const name = String(message.params?.name ?? "");
			const operation = name.startsWith(`${service.id}_`) ? name.slice(service.id.length + 1) : "";
			if (!Object.hasOwn(service.operations, operation)) continue;
			const reason = whyNot(service, operation, access);
			if (reason) record(`${service.id}/${operation}`, reason);
		}
	}
}

export function mcpHandler(env: Env, access: Access, record: Recorder) {
	return createMcpHandler(() => {
		const server = new McpServer({ name: "agent-proxy", version: "1.0.0" }, { instructions: ABOUT });
		let listed = 0;
		for (const service of SERVICES) {
			for (const [name, operation] of Object.entries(service.operations)) {
				// Only what is allowed is listed. runOperation checks the permission again on every call.
				if (whyNot(service, name, access) !== null) continue;
				listed++;
				server.registerTool(
					`${service.id}_${name}`,
					{
						title: `${service.title}: ${operation.title}`,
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
							console.log(JSON.stringify({ service: service.id, operation: name, outcome, ms: Date.now() - started }));
							record(`${service.id}/${name}`, outcome === "refused" ? "code" : outcome);
						};
						try {
							const result = await runOperation(service, name, args, env, access);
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
