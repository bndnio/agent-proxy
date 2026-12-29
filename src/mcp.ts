import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { ZodError } from "zod";
import { APPS } from "./apps";
import { isAllowed, Refused, runOperation } from "./gate";
import { type Env, MARKS, type Operation, SafeError } from "./types";

const ABOUT =
	"The owner chooses what is listed here. These apps can do more, but the owner has switched the rest off. " +
	"If something you're asked for isn't listed, say that it's switched off or not available in this proxy, and don't look for a way around it.";

/** Tells the agent what to watch out for, from the level and marks. */
function describe({ description, level, marks = [] }: Operation<any>): string {
	const warnings = [...(level === "delete" ? ["deletes or removes for good"] : []), ...marks.map((mark) => MARKS[mark])];
	if (level === "read" || warnings.length === 0) return description;
	return `${description} Check with the owner before calling this. It ${warnings.join("; ")}.`;
}

export function mcpHandler(env: Env) {
	return createMcpHandler(() => {
		const server = new McpServer({ name: "agent-proxy", version: "1.0.0" }, { instructions: ABOUT });
		for (const app of APPS) {
			for (const [name, operation] of Object.entries(app.operations)) {
				// Only what is allowed is listed. runOperation checks the permission again on every call.
				if (!isAllowed(app, name)) continue;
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
						const done = (outcome: string) =>
							// A usage log for the owner, in Cloudflare's Logs tab. Names and outcomes only, never contents.
							console.log(JSON.stringify({ app: app.id, operation: name, outcome, ms: Date.now() - started }));
						try {
							const result = await runOperation(app, name, args, env);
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
		return server;
	});
}

/** Only messages written in this project are shown. Anything unexpected becomes one fixed line. */
function safeMessage(error: unknown): string {
	if (error instanceof SafeError) return error.message;
	if (error instanceof ZodError) return `Invalid input: ${error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`;
	return "The proxy hit an unexpected error.";
}
