/** Whether an action is allowed: first by the service's permissions.ts, then by the owner's page. */
import type { Service } from "../services/service";

/** What the owner's page allows one connection. permissions.ts still comes first. */
export interface Access {
	/** Service ids. */
	services: ReadonlySet<string>;
	/** As "service/operation". */
	actions: ReadonlySet<string>;
}

/** Refuses unless the service's permissions.ts says exactly true, under the operation's own area and level. */
export function allowedInCode({ operations, permissions }: Service, name: string): boolean {
	if (!Object.hasOwn(operations, name) || permissions?.enabled !== true) return false;
	const { area, level } = operations[name]!;
	if (area === undefined || !Object.hasOwn(permissions.actions, area)) return false;
	const levels = permissions.actions[area]!;
	const switches = Object.hasOwn(levels, level) ? levels[level]! : {};
	return Object.hasOwn(switches, name) && switches[name] === true;
}

/** Why a connection can't use an operation: "code" is permissions.ts, the others are the owner's page. null means it can. */
export type Reason = "code" | "service" | "off";
export function whyNot(service: Service, name: string, access: Access): Reason | null {
	if (!allowedInCode(service, name)) return "code";
	if (!access.services.has(service.id)) return "service";
	if (!access.actions.has(`${service.id}/${name}`)) return "off";
	return null;
}
