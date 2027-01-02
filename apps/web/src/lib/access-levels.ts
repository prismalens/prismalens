// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	ACCESS_LEVEL_LABEL,
	ACCESS_LEVEL_LINE,
	type AxisSource,
	type HarnessStatus,
	NO_SANDBOX,
	type SandboxCheck,
} from "@prismalens/wire";
import {
	ACCESS_LEVELS,
	type AccessLevel,
	DEFAULT_ACCESS_LEVEL,
	HARNESS_REGISTRY,
	type HarnessId,
	type LevelInForce,
	levelInForce,
	levelOfAgentMode,
	NO_MODE_KEY,
	resolveAccess,
	supportedLevels,
	UNREAD_ACCESS_LEVEL,
} from "@prismalens/wire/config/harness";
import { agentFacts } from "@/lib/agent-facts";

/** A stored level when PrismaLens knows it, else null; a list check, so no schema loads (#1130). */
export function knownAccessLevel(v: unknown): AccessLevel | null {
	return (ACCESS_LEVELS as readonly unknown[]).includes(v)
		? (v as AccessLevel)
		: null;
}

/** A lock only where the readiness check saw the agent's own sandbox hold the mode, never by its name (#673 w51). */
export function levelIcon(sandbox?: SandboxCheck | null): "lock" | null {
	return sandbox?.state === "enforced" ? "lock" : null;
}

/** What the last check said of this mode's sandbox, in one line. */
export function sandboxLine(sandbox?: SandboxCheck | null): string {
	if (!sandbox) return "Sandbox not checked yet.";
	if (sandbox.state === "enforced") return `Sandboxed: ${sandbox.reason}.`;
	if (sandbox.state === "none") return NO_SANDBOX;
	return `Sandbox unknown: ${sandbox.reason}.`;
}

/** The tag on the level a run takes when none is picked: where it came from (#673 w21), never the word Default (#907). */
export function levelTag(from: AxisSource): string {
	if (from === "agent") return "From your settings file";
	if (from === "prismalens") return "PrismaLens's pick";
	return "Set in Settings";
}

const harnessId = (h: HarnessStatus): HarnessId => h.id as HarnessId;

/** The agent mode a run at `level` asks for; `agent-default` where none. */
export function levelModeId(h: HarnessStatus, level: AccessLevel): string {
	return resolveAccess(harnessId(h), level).mode ?? NO_MODE_KEY;
}

/** The name of the agent's own mode a thread is in, where no level sets that mode; null otherwise. */
export function ownModeOf(t: {
	harness?: string | null;
	agentMode?: string | null;
	agentModeName?: string | null;
}): string | null {
	const agent = t.harness as HarnessId | undefined;
	if (!agent || !HARNESS_REGISTRY[agent] || !t.agentMode) return null;
	return levelOfAgentMode(agent, t.agentMode)
		? null
		: (t.agentModeName ?? t.agentMode);
}

/** The sandbox check for the mode a run at `level` runs. */
export function levelSandbox(
	h: HarnessStatus | undefined,
	level: AccessLevel,
): SandboxCheck | undefined {
	if (!h) return undefined;
	return h.checked?.sandbox?.[levelModeId(h, level)];
}

/** The row line under a level: what this agent runs at it. */
export function levelRowLine(h: HarnessStatus, level: AccessLevel): string {
	return resolveAccess(harnessId(h), level).line(
		h.checked ? { modes: h.checked.modes } : null,
	);
}

/** The Settings line under Permission: set here, the agent's own settings file, or PrismaLens's pick (#673 w21). */
export function permissionLine(
	h: HarnessStatus,
	set: AccessLevel | undefined,
	settingsUnread = false,
): string {
	if (set) return `${ACCESS_LEVEL_LABEL[set]}, set here.`;
	if (settingsUnread)
		return `${ACCESS_LEVEL_LABEL[UNREAD_ACCESS_LEVEL]}, until PrismaLens can read your settings.`;
	const fallback = `${ACCESS_LEVEL_LABEL[DEFAULT_ACCESS_LEVEL]}, PrismaLens's pick.`;
	const facts = agentFacts(h.id);
	if (facts?.noLevelReason) return `${fallback} ${facts.noLevelReason}`;
	if (facts?.modeMechanism === "none")
		return `${fallback} ${h.label} has no modes.`;
	const local = h.localDefault?.permission;
	if (!local) return fallback;
	if (local.unread)
		return `${ACCESS_LEVEL_LABEL[UNREAD_ACCESS_LEVEL]}, because PrismaLens could not read ${local.file}.`;
	if (local.level)
		return `${ACCESS_LEVEL_LABEL[local.level]}, from ${local.file} ("${local.value}").`;
	if (local.reason)
		return `${fallback} ${local.reason}, so "${local.value}" cannot apply.`;
	return `${fallback} No level matches "${local.value}" in ${local.file}.`;
}

/** What each agent's own settings still decide, under the Settings rows (#673 w21). */
export function agentNote(h: HarnessStatus): string | null {
	const note = agentFacts(h.id)?.ownSettingsNote;
	return note ? note(h.checked ? { modes: h.checked.modes } : null) : null;
}

/** The row note on a level the agent holds only by PrismaLens answering its asks. */
export const ASKS_NOTE = "Applies when this agent asks.";

const offeredModes = (h: HarnessStatus) => h.checked?.modes ?? null;

/** The levels this agent holds, from the modes its last check listed. */
export function levelsOffered(h: HarnessStatus | undefined): AccessLevel[] {
	return h && HARNESS_REGISTRY[harnessId(h)]
		? supportedLevels(harnessId(h), offeredModes(h))
		: [...ACCESS_LEVELS];
}

/** The level a run at `level` holds: itself, or a narrower one; null when none is offered. */
export function levelHeld(
	h: HarnessStatus | undefined,
	level: AccessLevel,
): LevelInForce | null {
	if (!h || !HARNESS_REGISTRY[harnessId(h)])
		return { asked: level, level, enforcement: "native", lowered: false };
	return levelInForce(harnessId(h), level, offeredModes(h));
}

/** Why the chip shows a different level than the one stored; null when it runs as stored. */
export function heldLine(
	h: HarnessStatus | undefined,
	level: AccessLevel,
): string | null {
	const held = levelHeld(h, level);
	if (held && !held.lowered) return null;
	return `${h?.label ?? "This agent"} doesn't offer ${ACCESS_LEVEL_LABEL[level]} here`;
}

/** Settings' line on a stored level the agent lacks: what runs instead, or that nothing can. */
export function inForceLine(
	h: HarnessStatus | undefined,
	level: AccessLevel,
): string | null {
	const lacks = heldLine(h, level);
	if (!lacks) return null;
	const held = levelHeld(h, level);
	return held
		? `${lacks}, so it runs at ${ACCESS_LEVEL_LABEL[held.level]}.`
		: `${lacks}, nor any narrower level, so a run stops before it starts.`;
}

/** Settings' line on a level held only by answering the agent's asks; null when its own mode holds it. */
export function asksLine(
	h: HarnessStatus | undefined,
	level: AccessLevel,
): string | null {
	const held = levelHeld(h, level);
	return held?.enforcement === "asks"
		? `${ACCESS_LEVEL_LABEL[held.level]} applies when this agent asks.`
		: null;
}

/** A level's row words, with {@link ASKS_NOTE} where only answered asks hold it. */
export function levelLine(
	h: HarnessStatus | undefined,
	level: AccessLevel,
): string {
	const asks =
		levelHeld(h, level)?.enforcement === "asks" ||
		(!!h &&
			!!HARNESS_REGISTRY[harnessId(h)] &&
			resolveAccess(harnessId(h), level).enforcement === "asks");
	return asks
		? `${ACCESS_LEVEL_LINE[level]} ${ASKS_NOTE}`
		: ACCESS_LEVEL_LINE[level];
}
