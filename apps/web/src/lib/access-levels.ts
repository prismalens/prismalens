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
	HARNESS_REGISTRY,
	type HarnessId,
	type LevelInForce,
	levelInForce,
	NO_MODE_KEY,
	resolveAccess,
	supportedLevels,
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

/** Where an unset level comes from when it is not PrismaLens's own; null when there is nothing to add (#673 w21). */
export function permissionLine(
	h: HarnessStatus,
	set: AccessLevel | undefined,
	settingsUnread = false,
): string | null {
	if (set) return null;
	if (settingsUnread) return "PrismaLens could not read your settings";
	const local = h.localDefault?.permission;
	if (!local || noLevelsHelp(h)) return null;
	if (local.unread) return `PrismaLens could not read ${local.file}`;
	if (local.level) return `From ${local.file} ("${local.value}")`;
	return `"${local.value}" in ${local.file} has no level here`;
}

/** Why the agent has no level of its own. */
export function noLevelsHelp(h: HarnessStatus): string | undefined {
	const facts = agentFacts(h.id);
	if (facts?.noLevelReason) return facts.noLevelReason;
	return facts?.modeMechanism === "none"
		? `${h.label} has no modes.`
		: undefined;
}

/** The "?" beside the agent's name: why it has no levels, and what its own settings still decide. */
export function agentHelp(h: HarnessStatus): string | undefined {
	return (
		[noLevelsHelp(h), agentFacts(h.id)?.ownSettingsNote]
			.filter(Boolean)
			.join(" ") || undefined
	);
}

/** Where this agent does more at a level than the level's line says. */
export function agentNote(h: HarnessStatus): string | null {
	const note = agentFacts(h.id)?.levelNote;
	return note ? note(h.checked ? { modes: h.checked.modes } : null) : null;
}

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

/** On a level that asks, for an agent with no modes: only what it asks about can wait for you. */
export function asksLine(
	h: HarnessStatus | undefined,
	level: AccessLevel,
): string | null {
	const held = levelHeld(h, level);
	return h &&
		held?.enforcement === "asks" &&
		held.level !== "full-access" &&
		agentFacts(h.id)?.modeMechanism === "none"
		? `${h.label} itself decides when to ask.`
		: null;
}

/** A level's row words, and where the agent itself decides what to ask. */
export function levelLine(
	h: HarnessStatus | undefined,
	level: AccessLevel,
): string {
	const asks = asksLine(h, level);
	return asks
		? `${ACCESS_LEVEL_LINE[level]} ${asks}`
		: ACCESS_LEVEL_LINE[level];
}
