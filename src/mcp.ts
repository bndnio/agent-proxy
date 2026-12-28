import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { ZodError } from "zod";
import { type Permissions, PERMISSIONS } from "../permissions";
import { APPS } from "./apps";
import { isAllowed, Refused, runOperation } from "./gate";
import { type Env, SafeError } from "./types";

export function mcpHandler(env: Env) {
	return createMcpHandler(() => {
		const server = new McpServer({ name: "agent-proxy", version: "1.0.0" });
		for (const app of APPS) {
			if ((PERMISSIONS as Permissions)[app.id]?.enabled !== true) continue; // an app that is off isn't shown at all
			for (const [name, operation] of Object.entries(app.operations)) {
				const on = isAllowed(app, name);
				server.registerTool(
					`${app.id}_${name}`,
					{
						title: `${app.title}: ${operation.title}`,
						// Operations that are off stay visible so an agent can say that they are off. Calling one is refused.
						description: on ? operation.description : `NOT ALLOWED by the owner. Calling it is refused. ${operation.description}`,
						inputSchema: operation.input,
						annotations: { readOnlyHint: operation.kind === "read", destructiveHint: false, openWorldHint: false },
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
