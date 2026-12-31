/**
 * The services this proxy knows. Each has a folder here with the same name as its id.
 * What agents may do in one is in its permissions.ts. The README says how to add one.
 */
import { github } from "./github";
import { githubOrg } from "./github_org";
import type { Service } from "./service";
import { solidtime } from "./solidtime";

export const SERVICES: readonly Service[] = [solidtime, github, githubOrg];
