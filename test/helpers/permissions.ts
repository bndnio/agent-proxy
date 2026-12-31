/** Permissions made for a test, so that no test depends on which switches are on in the real files. */
import type { Env } from "../../src/env";
import { runOperation } from "../../src/gate";
import type { Access } from "../../src/gate/permission";
import type { Level, Permissions, Service } from "../../src/services/service";
import { KEYS } from "./internet";

/** A service with only these switches, each under its own area and level. */
export function withSwitches(service: Service, switches: Record<string, unknown>, more: Partial<Permissions> = {}): Service {
	const actions: Record<string, any> = {};
	for (const [name, value] of Object.entries(switches)) {
		const { area, level } = service.operations[name]!;
		((actions[area!] ??= {})[level] ??= {})[name] = value;
	}
	return { ...service, permissions: { enabled: true, actions, settings: {}, ...more } };
}
export const allowing = (service: Service, ...names: string[]) => withSwitches(service, Object.fromEntries(names.map((name) => [name, true])));
export const allowingEverything = (service: Service) => allowing(service, ...Object.keys(service.operations));

/** Real permissions with every switch set again. For vi.mock on a permissions.ts. */
export function switchedBy(real: { PERMISSIONS: Permissions }, on: (level: Level) => boolean): { PERMISSIONS: Permissions } {
	const areas = Object.entries(real.PERMISSIONS.actions).map(([area, levels]) => [
		area,
		Object.fromEntries(Object.entries(levels).map(([level, switches]) => [level, Object.fromEntries(Object.keys(switches).map((name) => [name, on(level as Level)]))])),
	]);
	return { PERMISSIONS: { ...real.PERMISSIONS, actions: Object.fromEntries(areas) } };
}

/** A connection with everything switched on, so that the permissions in the code are what decides. */
export const EVERYTHING_ON: Access = { services: { has: () => true } as unknown as ReadonlySet<string>, actions: { has: () => true } as unknown as ReadonlySet<string> };
export const run = (service: Service, name: string, args: unknown, keys: Env = KEYS) => runOperation(service, name, args, keys, EVERYTHING_ON) as Promise<any>;
