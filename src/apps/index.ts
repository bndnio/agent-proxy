/**
 * The apps this proxy knows. To add one, write its module next to solidtime.ts
 * and list it here. Then add its section to permissions.ts, which is what allows anything.
 */
import type { AppModule } from "../types";
import { github, githubOrg } from "./github";
import { solidtime } from "./solidtime";

export const APPS: readonly AppModule[] = [solidtime, github, githubOrg];
