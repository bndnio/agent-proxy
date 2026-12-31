/** The gate. Every request from an agent goes through runOperation, which checks permission before anything else. */
import type { Env } from "../env";
import type { Service } from "../services/service";
import { SafeError } from "../shared/errors";
import { type Access, whyNot } from "./permission";
import { caller, Refused } from "./request";

export { Refused };

export async function runOperation(
	service: Service,
	name: string,
	args: unknown,
	env: Env,
	access: Access,
): Promise<unknown> {
	if (whyNot(service, name, access) !== null) {
		throw new Refused(`Refused: "${name}" is not allowed for ${service.title}. Only the owner can allow it.`);
	}
	const operation = service.operations[name]!;
	const input = operation.input.parse(args ?? {});
	const key = (env as unknown as Record<string, unknown>)[service.secret];
	if (typeof key !== "string" || !key.trim()) throw new SafeError(`The ${service.title} key has not been added in Cloudflare yet.`);
	const context = await service.prepare.run(caller(service, key.trim(), service.prepare.routes), service.permissions.settings);
	return operation.run(input, caller(service, key.trim(), operation.routes), context);
}
