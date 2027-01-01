// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	FollowUpRoute,
	HarnessProbeOutcome,
	RunChoice,
} from "@prismalens/wire";
import {
	type AccessLevel,
	HARNESS_IDS,
	HARNESS_REGISTRY,
	type HarnessId,
	reopens,
} from "@prismalens/wire/config/harness";
import { z } from "zod";
import type { HarnessSelection } from "../../host/config/harness-selection.js";

/** One agent's own session in a thread (#1168); `seenSeq` null until its seed or first prompt landed. */
const AgentSessionSchema = z.object({
	/** Absent on entries keyed by their harness id, the external login's key (#1398). */
	harness: z.enum(HARNESS_IDS).optional(),
	acpSessionId: z.string().nullable(),
	seenSeq: z.number().int().nullable(),
	/** Prompts this session answered with a stop other than cancelled. */
	receipts: z.number().int().nonnegative().default(0),
	/** The tail of its last answered prompt, which a reload's replay must end with. */
	checkpoint: z.string().nullable().default(null),
	model: z.string().nullable(),
	effort: z.string().nullable(),
	speed: z.string().nullable().optional(),
	/** It started work on its own when reopened: it gets handoffs from then on. */
	noReturn: z.boolean().optional(),
});
export type AgentSession = z.infer<typeof AgentSessionSchema> & {
	harness: HarnessId;
};
/** Keyed by instance key: an isolated instance's id, else the harness id (#1398). */
export type AgentSessions = Record<string, AgentSession>;

/** Which session a thread's agent keeps: its isolated instance's, else its external login's. */
export function sessionKey(
	harness: HarnessId,
	instance?: string | null,
): string {
	return instance ?? harness;
}

/** The session key of the agent a thread row is bound to; null when it names none. */
export function rowKey(row: {
	harness: string | null;
	agentInstance?: string | null;
}): string | null {
	const harness = HARNESS_IDS.find((h) => h === row.harness);
	return harness ? sessionKey(harness, row.agentInstance) : null;
}

/** The stored map; an unparsable or missing column is no entries. */
export function agentSessionsOf(
	json: string | null | undefined,
): AgentSessions {
	if (!json) return {};
	try {
		const raw = JSON.parse(json) as Record<string, unknown>;
		const out: AgentSessions = {};
		for (const [key, value] of Object.entries(raw ?? {})) {
			const parsed = AgentSessionSchema.safeParse(value);
			if (!parsed.success) continue;
			const named = HARNESS_IDS.find((h) => h === key);
			const harness = parsed.data.harness ?? named;
			// A harness id keys only that harness's external login.
			if (!harness || (named && named !== harness)) continue;
			out[key] = { ...parsed.data, harness };
		}
		return out;
	} catch {
		return {};
	}
}

/**
 * Agents never returned to: reopening their session can start work before
 * PrismaLens applies the level. codex-acp 2.6.0 tracks a goal turn Codex
 * auto-starts on thread/resume and thread/load (src/CodexAcpServer.ts:1305, :1657, :1936).
 */
export const NO_RETURN: Partial<Record<HarnessId, string>> = {
	codex: "codex-acp 2.6.0 auto-starts a stored goal turn on resume or load",
};

/** Whether a send to `harness` can go back to its own session, or why it hands off instead. */
function returnable(
	entry: AgentSession | undefined,
	harness: HarnessId,
	to: Pick<RunChoice, "model" | "effort" | "speed">,
): true | "autonomous" | "default" | null {
	if (!entry?.acpSessionId || !reopens(HARNESS_REGISTRY[harness])) return null;
	if (NO_RETURN[harness] || entry.noReturn) return "autonomous";
	// The agent's default can't be put back on a session that ran a named value.
	if (
		(to.model === null && entry.model) ||
		(to.effort === null && entry.effort) ||
		(to.speed === null && entry.speed)
	)
		return "default";
	return true;
}

/**
 * Where a finished run's follow-up goes: the run's own session when the same
 * agent can load it, back to another agent's own session it left here (#1168),
 * else a fresh session of the chosen agent seeded by a handoff. Null when the
 * run names no agent and none was chosen.
 */
export function followUpRoute(
	inv: {
		harness: string | null;
		agentInstance?: string | null;
		acpSessionId: string | null;
		agentSessions?: string | null;
	},
	chosen?: HarnessId,
	to: Pick<RunChoice, "model" | "effort" | "speed" | "agentInstance"> = {},
): {
	route: FollowUpRoute;
	harness: HarnessId;
	/** Absent is the harness's external login. */
	agentInstance?: string;
	noReturn?: "autonomous" | "default";
} | null {
	const own = HARNESS_IDS.find((h) => h === inv.harness);
	const harness = chosen ?? own;
	if (!harness) return null;
	// A named instance wins; naming only an agent means its own login; naming neither keeps the thread's (#1398).
	const agentInstance =
		to.agentInstance ??
		(chosen === undefined ? (inv.agentInstance ?? null) : null);
	const key = sessionKey(harness, agentInstance);
	const bound = agentInstance ? { agentInstance } : {};
	const sessions = agentSessionsOf(inv.agentSessions);
	if (own && key === sessionKey(own, inv.agentInstance)) {
		const loads = !!inv.acpSessionId && reopens(HARNESS_REGISTRY[harness]);
		// A session that started work on its own when reopened is never reopened again.
		const tripped =
			sessions[key]?.noReturn &&
			sessions[key]?.acpSessionId === inv.acpSessionId;
		if (loads && tripped)
			return {
				route: "handoff",
				harness,
				...bound,
				noReturn: "autonomous",
			};
		return { route: loads ? "load" : "handoff", harness, ...bound };
	}
	// A return's delta is cut by harness, so another instance of the thread's harness hands off (#1398, X7 owns switching).
	if (harness === own) return { route: "handoff", harness, ...bound };
	const back = returnable(sessions[key], harness, to);
	if (back === true) return { route: "return", harness, ...bound };
	return {
		route: "handoff",
		harness,
		...bound,
		...(back ? { noReturn: back } : {}),
	};
}

/**
 * The agent whose default model must be named: a reopened session keeps the model
 * it last ran, so asking it for none changes nothing. Null when nothing needs naming.
 */
export function namesDefaultModel(
	inv: Parameters<typeof followUpRoute>[0] & { model: string | null },
	to: RunChoice,
): { harness: HarnessId; agentInstance?: string } | null {
	if (to.model !== null || !inv.model) return null;
	const plan = followUpRoute(inv, to.harness, to);
	return plan?.route === "load" ? plan : null;
}

/** Each agent's own session for the thread's record (#1168); never the checkpoint text. */
export function sessionsOf(inv: {
	harness: string | null;
	agentInstance?: string | null;
	agentSessions?: string | null;
}): Array<{
	harness: string;
	agentInstance: string | null;
	seenSeq: number | null;
	current: boolean;
	returnable: boolean;
	model: string | null;
	effort: string | null;
	speed: string | null;
}> {
	const current = inv.harness
		? sessionKey(inv.harness as HarnessId, inv.agentInstance)
		: null;
	return Object.entries(agentSessionsOf(inv.agentSessions)).map(([key, e]) => ({
		harness: e.harness,
		agentInstance: key === e.harness ? null : key,
		seenSeq: e.seenSeq,
		current: key === current,
		returnable: returnable(e, e.harness, {}) === true,
		model: e.model,
		effort: e.effort,
		speed: e.speed ?? null,
	}));
}

/** What stops the recipient taking the handoff, and the fix; null when it can. */
export function handoffPreflight(
	harness: HarnessId,
	selection: HarnessSelection,
	checked: HarnessProbeOutcome | null,
): { problem: string; fix: string } | null {
	const row = HARNESS_REGISTRY[harness];
	if (!selection.runnable)
		return {
			problem: selection.reason,
			fix:
				selection.failure === "model-unsupported"
					? "Pick another model on the model chip."
					: selection.failure === "env-pinned-other"
						? "Unset PRISMALENS_HARNESS, or pick the agent it names."
						: `Install it (${row.install}), or pick another agent.`,
		};
	if (checked === "sign-in-needed")
		return {
			problem: `${row.label} is not signed in.`,
			fix: `Sign in: ${row.loginHint}.`,
		};
	return null;
}

/** A handoff keeps the run's level; a run from before levels gets the narrowest. */
export function inheritedLevel(level: AccessLevel | undefined): AccessLevel {
	return level ?? "supervised";
}
