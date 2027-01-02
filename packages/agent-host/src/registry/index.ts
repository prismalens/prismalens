// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Pure data and pure functions: no `node:` import, safe for the browser. */
import { AGENT_IDS, AGENT_REGISTRY, type AgentId } from "./agents.js";
import {
	ACCESS_LEVELS,
	type AccessLevel,
	type LevelEnforcement,
	type LevelFacts,
} from "./levels.js";

export * from "./agents.js";
export * from "./facts.js";
export * from "./history.js";
export * from "./isolation.js";
export { claudeFlags } from "./launch-args.js";
export * from "./levels.js";
export { opencodeSessionRules } from "./opencode.js";

/** A mode by id and the agent's own display name for it. */
export interface NamedMode {
	id: string;
	name: string;
}

/** One level on one agent, its modes named by the agent's own words. */
export interface ResolvedLevel {
	level: AccessLevel;
	/** Null when the agent has no modes and the host answers each ask. */
	mode: NamedMode | null;
	fallback: NamedMode | null;
	mechanism: string;
	sessionRules?: LevelFacts["sessionRules"];
}

/** Each agent's display name per mode id, so neither product shows a made-up label (#907). */
export const MODE_NAMES: Readonly<
	Record<AgentId, Readonly<Record<string, string>>>
> = Object.fromEntries(
	AGENT_IDS.map((id) => [id, AGENT_REGISTRY[id].modeNames]),
) as Record<AgentId, Readonly<Record<string, string>>>;

/** The agent's own name for `modeId`, preferring what its last probe offered. */
export function modeName(
	agent: AgentId,
	modeId: string,
	offered?: readonly NamedMode[] | null,
): string | null {
	return (
		offered?.find((m) => m.id === modeId)?.name ??
		AGENT_REGISTRY[agent].modeNames[modeId] ??
		null
	);
}

function named(
	agent: AgentId,
	id: string | null | undefined,
	offered?: readonly NamedMode[] | null,
): NamedMode | null {
	if (!id) return null;
	const name = modeName(agent, id, offered);
	if (!name) throw new Error(`${agent} has no display name for mode ${id}`);
	return { id, name };
}

export function resolveLevel(
	agent: AgentId,
	level: AccessLevel,
	offered?: readonly NamedMode[] | null,
): ResolvedLevel {
	const facts = AGENT_REGISTRY[agent].levels[level];
	return {
		level,
		mode: named(agent, facts.mode, offered),
		fallback: named(agent, facts.fallbackMode, offered),
		mechanism: facts.mechanism,
		...(facts.sessionRules ? { sessionRules: facts.sessionRules } : {}),
	};
}

/** The first level whose mode is `modeId`; null for an id no level sets. */
export function levelOfAgentMode(
	agent: AgentId,
	modeId: string | null,
): AccessLevel | null {
	if (!modeId) return null;
	const row = AGENT_REGISTRY[agent];
	return ACCESS_LEVELS.find((l) => row.levels[l].mode === modeId) ?? null;
}

/** The level a run actually holds when one is asked for; `lowered` when that is a narrower one. */
export interface LevelInForce {
	asked: AccessLevel;
	level: AccessLevel;
	enforcement: LevelEnforcement;
	lowered: boolean;
}

/** What `level` runs as, given the modes the agent advertised; null when it cannot run at or below it. */
function runsAs(
	agent: AgentId,
	level: AccessLevel,
	offered?: readonly { id: string }[] | null,
): Omit<LevelInForce, "asked" | "lowered"> | null {
	const row = AGENT_REGISTRY[agent];
	const facts = row.levels[level];
	// Auto is the agent's own reviewer: without one to select, nothing stands in for it.
	if (level === "auto" && !row.autoReviewer) return null;
	const own = { level, enforcement: facts.enforcement };
	if (!offered?.length || !facts.mode) return own;
	const has = (id?: string) => !!id && offered.some((m) => m.id === id);
	if (has(facts.mode)) return own;
	if (!has(facts.fallbackMode)) return null;
	if (facts.fallbackEnforcement) return { level, enforcement: "asks" };
	const runs = levelOfAgentMode(agent, facts.fallbackMode ?? null);
	return runs && ACCESS_LEVELS.indexOf(runs) < ACCESS_LEVELS.indexOf(level)
		? { level: runs, enforcement: row.levels[runs].enforcement }
		: null;
}

/** The levels this agent holds as themselves; before a check lists its modes, every declared one. */
export function supportedLevels(
	agent: AgentId,
	offered?: readonly { id: string }[] | null,
): AccessLevel[] {
	return ACCESS_LEVELS.filter((l) => runsAs(agent, l, offered)?.level === l);
}

/** `asked`, else the nearest narrower level the agent holds; never a wider one, so null when none is. */
export function levelInForce(
	agent: AgentId,
	asked: AccessLevel,
	offered?: readonly { id: string }[] | null,
): LevelInForce | null {
	for (let i = ACCESS_LEVELS.indexOf(asked); i >= 0; i--) {
		const runs = runsAs(agent, ACCESS_LEVELS[i] as AccessLevel, offered);
		if (runs) return { asked, ...runs, lowered: runs.level !== asked };
	}
	return null;
}

/** Env names the host sets itself on this agent's child; Settings refuses them as stored values (#907). */
export function reservedEnvNames(agent: AgentId): string[] {
	const d = AGENT_REGISTRY[agent];
	const names = new Set(
		Object.keys(
			d.acpEnv({
				configDir: "x",
				dataDir: "x",
				cwd: "x",
				companionPath: "x",
				shipped: true,
			}),
		),
	);
	if (d.configDir) names.add(d.configDir.envKey);
	if (d.customModelEnvKey) names.add(d.customModelEnvKey);
	return [...names];
}

/** Whether the agent runs `mode` under its own OS sandbox at all; whether that sandbox works here is a probe's call. */
export function runsInSandbox(agent: AgentId, mode: string | null): boolean {
	const sandboxed = AGENT_REGISTRY[agent].sandboxedModes ?? [];
	return !!mode && sandboxed.includes(mode);
}
