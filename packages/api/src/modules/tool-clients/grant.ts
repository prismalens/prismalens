// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { ACCESS_LEVELS, type AccessLevel } from "@prismalens/agent-host";
import type { ToolClient } from "@prismalens/database";
import type { CallerOrigin } from "./caller.js";

/** What an outside tool may ever ask for. Merge, delete, settings and answering for the person have no entry. */
export type ToolClientAction = "read" | "start" | "send" | "stop" | "organize";

/** The project and level a call would act on; for a running thread, the level its agent really has. */
export interface ToolClientTarget {
	/** Null: a thread with no project. */
	projectId: string | null;
	/** Null: no stored level, or a mode PrismaLens can't place. It counts as full access. */
	level: AccessLevel | null;
}

export type Refusal =
	| "revoked"
	| "expired"
	| "needs_allow"
	| "refused_by_user"
	| "view_only"
	| "not_found"
	| "above_level";

export type Verdict = { ok: true } | { ok: false; code: Refusal };

export type Grant = Pick<
	ToolClient,
	"revokedAt" | "expiresAt" | "origins" | "scope" | "projects" | "level"
>;

const no = (code: Refusal): Verdict => ({ ok: false, code });

function parsed(json: string): unknown {
	try {
		return JSON.parse(json);
	} catch {
		return undefined;
	}
}

/** The person's answer for this origin; anything but a stored answer is a question still open. */
function answerFor(
	origins: string,
	origin: CallerOrigin,
): "allowed" | "refused" | null {
	const all = parsed(origins);
	if (typeof all !== "object" || all === null) return null;
	const answer = Object.entries(all).find(([key]) => key === origin)?.[1];
	return answer === "allowed" || answer === "refused" ? answer : null;
}

function reachesProject(projects: string | null, id: string | null): boolean {
	if (projects === null) return true;
	const list = parsed(projects);
	return id !== null && Array.isArray(list) && list.includes(id);
}

/**
 * The one answer to "may this connection do this now", asked again at each last step with the
 * grant as it stands then. A thread outside its projects is `not_found`, as if it weren't there.
 */
export function may(
	grant: Grant,
	origin: CallerOrigin,
	action: ToolClientAction,
	target: ToolClientTarget | null,
	now: Date,
): Verdict {
	if (grant.revokedAt) return no("revoked");
	if (grant.expiresAt && grant.expiresAt <= now) return no("expired");
	const answer = answerFor(grant.origins, origin);
	if (answer === null) return no("needs_allow");
	if (answer === "refused") return no("refused_by_user");
	if (target && !reachesProject(grant.projects, target.projectId))
		return no("not_found");
	if (action === "read") return { ok: true };
	if (grant.scope !== "work") return no("view_only");
	if (action === "start" || action === "send") {
		const limit = (ACCESS_LEVELS as readonly string[]).indexOf(grant.level);
		const asked = ACCESS_LEVELS.indexOf(target?.level ?? "full-access");
		if (asked > limit) return no("above_level");
	}
	return { ok: true };
}
