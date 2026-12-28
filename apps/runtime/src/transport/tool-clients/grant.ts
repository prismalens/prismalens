// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { ACCESS_LEVELS, type AccessLevel } from "@prismalens/agent-host";
import type { ToolClient } from "../../store/index.js";

/** What an outside app may ever ask for. Merge, delete, settings and answering for the person have no entry. */
export type ToolClientAction =
	"read" | "start" | "send" | "stop" | "organize" | "add_project";

/** The project and level a call would act on; for a running thread, the level its agent really has. */
export interface ToolClientTarget {
	/** Null: a thread with no project. */
	projectId: string | null;
	/** Null: no stored level, or a mode PrismaLens can't place. It counts as full access. */
	level: AccessLevel | null;
}

/** A connection nobody uses this long is off, whether or not anything has marked it so. */
export const UNUSED_DAYS = 30;

export type Refusal =
	"off" | "not_found" | "view_only" | "above_level" | "some_projects";

export type Verdict = { ok: true } | { ok: false; code: Refusal };

export type Grant = Pick<
	ToolClient,
	| "signInId"
	| "offAt"
	| "allowedAt"
	| "lastUsedAt"
	| "scope"
	| "projects"
	| "level"
>;

const no = (code: Refusal): Verdict => ({ ok: false, code });

/** The stored project ids; null is every project. A value that can't be read reaches none. */
export function projectsOf(stored: string | null): string[] | null {
	if (stored === null) return null;
	try {
		const list: unknown = JSON.parse(stored);
		return Array.isArray(list) && list.every((id) => typeof id === "string")
			? list
			: [];
	} catch {
		return [];
	}
}

/** When it goes off by itself. */
export function unusedAt(grant: Pick<Grant, "allowedAt" | "lastUsedAt">): Date {
	const last = grant.lastUsedAt ?? grant.allowedAt;
	return new Date(last.getTime() + UNUSED_DAYS * 86_400_000);
}

/**
 * The one answer to "may this connection do this now", asked again at each last step with the
 * grant as it stands then. `signInId` is the sign-in the call came with: one from before a
 * disconnect stays off after the app signs in again. A thread outside its projects is
 * `not_found`, as if it weren't there.
 */
export function may(
	grant: Grant,
	signInId: string,
	action: ToolClientAction,
	target: ToolClientTarget | null,
	now: Date,
): Verdict {
	if (grant.offAt || grant.signInId !== signInId || unusedAt(grant) <= now)
		return no("off");
	const projects = projectsOf(grant.projects);
	if (
		target &&
		projects &&
		(target.projectId === null || !projects.includes(target.projectId))
	)
		return no("not_found");
	if (action === "read") return { ok: true };
	if (grant.scope !== "work") return no("view_only");
	// A new project is outside any list of them, so only all projects covers it.
	if (action === "add_project" && projects) return no("some_projects");
	if (action === "start" || action === "send") {
		const limit = (ACCESS_LEVELS as readonly string[]).indexOf(grant.level);
		const asked = ACCESS_LEVELS.indexOf(target?.level ?? "full-access");
		if (asked > limit) return no("above_level");
	}
	return { ok: true };
}
