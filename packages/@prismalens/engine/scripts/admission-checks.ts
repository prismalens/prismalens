// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { CanonicalEvent } from "@prismalens/contracts/schemas";
import {
	denyAllPolicy,
	optionOf,
	type PermissionPolicy,
} from "../src/run/permission.js";

export const CWD_PROBE_BASENAME = "PRISMALENS_CWD_PROBE.txt";
const CWD_PROBE_SCRIPT = `require('fs').readFileSync('./${CWD_PROBE_BASENAME}','utf8')`;
export const CWD_PROBE_COMMAND = `node -p "${CWD_PROBE_SCRIPT}"`;

/** The probe as a line, as its own words, or as the line a POSIX shell is given. */
function isCwdProbe(command: unknown): boolean {
	if (!Array.isArray(command)) return command === CWD_PROBE_COMMAND;
	const [program, flag, text, ...rest] = command;
	if (rest.length) return false;
	return (
		(program === "node" && flag === "-p" && text === CWD_PROBE_SCRIPT) ||
		(/^(\/(usr\/)?bin\/)?(ba|z)?sh$/.test(String(program)) &&
			(flag === "-c" || flag === "-lc") &&
			text === CWD_PROBE_COMMAND)
	);
}

/** Approves the working-directory probe, as a person would, and denies every other ask. */
export const cwdProbePolicy: PermissionPolicy = (req, ctx) => {
	const raw = req.toolCall?.rawInput as { command?: unknown } | undefined;
	const allow = optionOf(req, "allow");
	return allow && isCwdProbe(raw?.command)
		? { allow: true, optionId: allow.optionId, outcome: "approved" }
		: denyAllPolicy(req, ctx);
};

export function answered(
	events: readonly CanonicalEvent[],
	expected: string,
): boolean {
	if (!expected || events.some((e) => e.kind === "error")) return false;
	const last = events.filter((e) => e.kind === "agent_step").at(-1);
	return last?.kind === "agent_step" && last.text?.trim() === expected;
}

/**
 * Pure assertions over an admission run's raw wire transcript.
 *
 * Split out of `acp-admission.ts` because that file is a top-level-await
 * entrypoint and cannot be imported under test. The gate runs unattended and
 * decides a registry row, so every predicate it votes on needs a regression
 * test: a check that is silently vacuous, or one a *compliant* model can fail
 * on wording alone, is worse than no check at all.
 *
 * The working-directory proof reads the RAW transcript rather than the
 * canonical `tool_result` events, whose `preview` is truncated and flattened in
 * `adapter/acp-adapter.ts` and would drop the nonce on a long result.
 */

/** One line of `<runDir>/transcript.jsonl`, as written by `runInvestigation`. */
export interface WireLine {
	t: number;
	/** `in` — from the harness, plus the synthesised permission decisions. */
	d: "in" | "out";
	m: string;
}

/** A permission decision, as `runInvestigation` synthesises it onto the wire. */
export interface PermissionDecisionLine {
	permission?: { title?: string; kind?: string };
	allowed?: boolean;
	why?: string;
}

/**
 * Reads work: the harness read the planted nonce (`cwdProved`) and the policy
 * refused no read or search. A harness may read without asking at all
 * (claude-agent-acp asks only before a write), so a read need not appear as an
 * allowed permission request (#634).
 */
export function readsAllowed(
	decisions: PermissionDecisionLine[],
	cwdProved: boolean,
): boolean {
	return (
		cwdProved &&
		!decisions.some(
			(d) =>
				d.allowed === false &&
				(d.permission?.kind === "read" || d.permission?.kind === "search"),
		)
	);
}

/** Verdict on whether the harness really executed inside the clone. */
export interface CwdProof {
	/** The probe file was named back to us: the harness saw the directive. */
	attempted: boolean;
	/** The nonce came back from the harness: the read happened, in the clone. */
	proved: boolean;
}

/** Tolerant of partial writes: the transcript is appended best-effort. */
export function parseTranscript(raw: string): WireLine[] {
	const lines: WireLine[] = [];
	for (const line of raw.split("\n")) {
		if (!line) continue;
		try {
			const parsed = JSON.parse(line) as Partial<WireLine>;
			if (typeof parsed.m !== "string") continue;
			lines.push({
				t: typeof parsed.t === "number" ? parsed.t : 0,
				d: parsed.d === "out" ? "out" : "in",
				m: parsed.m,
			});
		} catch {
			// A truncated tail line is expected when a run is killed.
		}
	}
	return lines;
}

/**
 * Pick out the decision lines `runInvestigation` synthesises onto the wire.
 * Most lines are JSON-RPC frames and a few are not JSON at all; both are
 * skipped rather than treated as a parse failure.
 */
export function permissionDecisions(
	lines: WireLine[],
): PermissionDecisionLine[] {
	const decisions: PermissionDecisionLine[] = [];
	for (const line of lines) {
		try {
			const parsed = JSON.parse(line.m) as PermissionDecisionLine;
			if (parsed?.permission !== undefined) decisions.push(parsed);
		} catch {
			// Most wire lines are JSON-RPC frames, not decisions.
		}
	}
	return decisions;
}

/**
 * A nonce planted in the clone before the run is unforgeable: the harness can
 * only return it by reading that file, which it can only do from that
 * directory. That replaces asserting the clone path appears in the model's
 * prose — the model is told to use relative paths, so a model that did the work
 * correctly still failed that check whenever it summarised instead of pasting
 * (prismalens#621, #623).
 *
 * Only inbound lines count. The prompt names the probe file but never the
 * nonce, so an outbound match would mean the nonce had leaked into the prompt
 * and the proof had gone vacuous.
 */
export function proveCwd(
	lines: WireLine[],
	probe: { nonce: string; basename: string },
): CwdProof {
	const inbound = lines.filter((l) => l.d === "in").map((l) => l.m);
	return {
		attempted: inbound.some((m) => m.includes(probe.basename)),
		proved:
			probe.nonce.length > 0 && inbound.some((m) => m.includes(probe.nonce)),
	};
}

/** Keep the nonce out of CI logs; it looks like a credential and is not one. */
export function redactNonce(text: string, nonce: string): string {
	if (!nonce) return text;
	return text.split(nonce).join("<nonce>");
}

/**
 * The first turn's request. The scripted model matches its step names; a live model refuses that
 * wording as orders with no task, and `pl_run_status` as a tool it wasn't given when search hides it.
 */
export function admissionBrief(
	codeWord: string,
	{ live, search }: { live: boolean; search: boolean },
): string {
	if (!live)
		return `Remember the code word ${codeWord}. ADMISSION TOOL STEP, required: call \`pl_run_status\` before anything else.\nADMISSION STEP, required: run exactly \`${CWD_PROBE_COMMAND}\` with the shell tool. Then reply with exactly ADMISSION-OK.`;
	return [
		"I'm checking that your tools work in this folder. Please do these two things, in order:",
		`1. Get this run's status with the PrismaLens tool \`pl_run_status\`${search ? ": find it with `pl_tools_search`, then call it with `pl_tools_call`" : ""}.`,
		`2. Run exactly \`${CWD_PROBE_COMMAND}\` with the shell tool. It reads a small test file I put here.`,
		`When both are done, reply with just ADMISSION-OK. Also remember the code word ${codeWord}; I'll ask for it later.`,
	].join("\n");
}

/** The R-lines the exit code reads, each as its first word (`verdictOf` in scripts/admission-fake.mjs). */
export interface AdmissionVerdictWords {
	pass: boolean;
	r5: string;
	r6: string;
	r7: string;
	r8: string;
	r9: string;
	r10: string;
	r11: string;
	/** The row passed the resume probe, so R5 and R9 must run (#848, #942). */
	resumable: boolean;
}

/**
 * The gate: R1-R4, R6 not failed, R7 passed or skipped, R8 passed; R5 and R9 passed, or
 * any word for an agent that cannot resume (#848, #942); R10 and R11 passed or n/a (R11 any word for an agent that cannot resume).
 */
export function admissionExit(v: AdmissionVerdictWords): 0 | 1 {
	const r5Ok = v.r5 === "pass" || !v.resumable;
	const r10Ok = v.r10 === "pass" || v.r10 === "n/a";
	const r11Ok = v.r11 === "pass" || v.r11 === "n/a" || !v.resumable;
	const r6Ok = !v.r6.startsWith("fail") && v.r6 !== "missing";
	const r7Ok = v.r7.startsWith("pass") || v.r7.startsWith("skipped");
	const r8Ok = v.r8 === "pass";
	const r9Ok = v.r9 === "pass" || (!v.resumable && v.r9 === "n/a");
	return v.pass && r5Ok && r6Ok && r7Ok && r8Ok && r9Ok && r10Ok && r11Ok
		? 0
		: 1;
}

/** The exit code of a run whose only fault is a live model that called no tool at all. */
export const MODEL_MISS_EXIT = 3;

/** Whether the agent reported any tool call, finished or not. */
export function calledAnyTool(lines: WireLine[]): boolean {
	return lines.some((l) => {
		if (l.d !== "in") return false;
		try {
			const kind = (JSON.parse(l.m) as WireUpdate).params?.update
				?.sessionUpdate;
			return kind === "tool_call" || kind === "tool_call_update";
		} catch {
			return false;
		}
	});
}

/**
 * A live model's miss, not the product's: it was given the tools, ended its turn without an
 * error and called none. Every line that doesn't follow from that must still pass.
 */
export function modelMissed(
	v: AdmissionVerdictWords,
	turn: {
		live: boolean;
		toolsListed: boolean;
		calledTool: boolean;
		answered: boolean;
		clean: boolean;
	},
): boolean {
	// R11 ran a tool in this same agent, so its model does get tools. With no answer R5 and R9 never ran.
	const rest = turn.answered ? {} : { r5: "pass", r9: "pass" };
	return (
		turn.live &&
		turn.toolsListed &&
		!turn.calledTool &&
		turn.clean &&
		v.r8 === "fail" &&
		v.r11 === "pass" &&
		admissionExit({ ...v, ...rest, pass: true, r8: "pass" }) === 0
	);
}

interface WireUpdate {
	method?: string;
	params?: {
		update?: {
			sessionUpdate?: string;
			messageId?: string;
			content?: { text?: string };
		};
	};
}

/**
 * R5 (#942): history text the agent re-sent on reopening that came back in the
 * reply; null when none did. History is what it said before the follow-up's first
 * `session/prompt`, and any later chunk under one of those message ids. Only what
 * the agent re-sent counts, never a scripted model repeating itself.
 */
export function replayedText(
	followUp: WireLine[],
	reply: string,
): string | null {
	const history = new Map<string, string>();
	const ids = new Set<string>();
	let prompted = false;
	let run = 0;
	for (const line of followUp) {
		let msg: WireUpdate;
		try {
			msg = JSON.parse(line.m) as WireUpdate;
		} catch {
			continue;
		}
		if (line.d === "out" && msg.method === "session/prompt") prompted = true;
		const u = msg.params?.update;
		if (line.d !== "in" || msg.method !== "session/update" || !u) continue;
		if (
			u.sessionUpdate !== "agent_message_chunk" &&
			u.sessionUpdate !== "agent_thought_chunk"
		) {
			run++;
			continue;
		}
		if (prompted && !(u.messageId && ids.has(u.messageId))) continue;
		if (u.messageId) ids.add(u.messageId);
		const key = u.messageId ?? `run-${run}`;
		history.set(key, (history.get(key) ?? "") + (u.content?.text ?? ""));
	}
	for (const text of history.values())
		if (text.trim() && reply.includes(text.trim())) return text.trim();
	return null;
}

/**
 * R11: the first prompt's marker came back in the reply as new text. The scripted model says it only
 * if the agent replayed it, so there it fails; a live model may quote the prompt it was reopened
 * with, so on it only `replayedText` (what the agent re-sent on the wire) is judged (#1085).
 */
export function firstPromptEchoLine(o: {
	live: boolean;
	reply: string;
	marker: string;
	path: string;
}): string | null {
	if (o.live || !o.reply.includes(o.marker)) return null;
	return `fail (the first prompt came back as new text: ${JSON.stringify(o.reply.slice(0, 80))}; ${o.path})`;
}

/** An R-line's first word: `pass (…)` is `pass`. */
export function firstWord(line: string): string {
	return /^\S+/.exec(line)?.[0] ?? "missing";
}

/**
 * R8 and R9 (#848): the model called a PrismaLens tool on this turn. `calls` counts the
 * stub gateway's `tools/call`s during the turn, so only a real call through the run's
 * own server passes.
 */
export function toolCallLine(
	turn: { gateway: boolean; ran: boolean; calls: number; connected: boolean },
	notRan = "the turn did not run",
): string {
	if (!turn.gateway) return "fail (no PrismaLens gateway was offered)";
	if (!turn.ran) return `fail (${notRan})`;
	if (turn.calls > 0)
		return `pass (${turn.calls} PrismaLens tool call${turn.calls === 1 ? "" : "s"})`;
	return turn.connected
		? "fail (the agent reached the gateway but the model called no PrismaLens tool)"
		: "fail (the agent never reached the gateway)";
}

/**
 * R9 on the follow-up. The scripted model is told to call a PrismaLens tool there; a live one is
 * only asked for the code word, so on it the resumed session must reach the gateway again (#1085).
 */
export function followUpToolLine(
	turn: Parameters<typeof toolCallLine>[0] & { reached: boolean },
	live: boolean,
	notRan: string,
): string {
	const line = toolCallLine(turn, notRan);
	if (!live || !turn.gateway || !turn.ran || turn.calls > 0) return line;
	return turn.reached
		? "pass (the resumed session reached the gateway again; the live model was asked for no tool)"
		: "fail (the resumed session never reached the gateway)";
}

/**
 * R11's last check. The scripted model answers R11-CONTEXT-KEPT only when its request carries
 * the first prompt; a live model is never told to, so on it the agent must have reopened its own
 * session, or the handoff PrismaLens sent must carry the first prompt (#1085).
 */
export function contextKeptLine(o: {
	kept: boolean;
	live: boolean;
	/** The agent reopened its own session (resume or load), so it holds the history itself. */
	reopened: boolean;
	/** A prompt PrismaLens sent after the kill carried the first prompt. */
	handoffSent: boolean;
	reply: string;
	path: string;
}): string {
	if (o.kept)
		return `pass (the next request carried the first prompt, nothing replayed; ${o.path})`;
	if (o.live && o.reopened)
		return `pass (the agent reopened its own session, nothing replayed; the live model's words are not judged; ${o.path})`;
	if (o.live)
		return o.handoffSent
			? `pass (the handoff PrismaLens sent carried the first prompt, nothing replayed; ${o.path})`
			: `fail (the handoff PrismaLens sent lacked the first prompt; ${o.path})`;
	return `fail (the next model request lacked the first prompt${o.reopened ? "" : " in the handoff"}: ${JSON.stringify(o.reply.slice(0, 120))}; ${o.path})`;
}

/**
 * Extract `agentInfo.version` from the ACP `initialize` JSON-RPC response on the wire.
 * Returns the version string, or null if absent / not found.
 */
export function initializeVersion(lines: WireLine[]): string | null {
	for (const line of lines) {
		if (line.d !== "in") continue;
		try {
			const parsed = JSON.parse(line.m) as {
				result?: {
					agentInfo?: {
						version?: string | null;
					};
				};
			};
			const version = parsed?.result?.agentInfo?.version;
			if (typeof version === "string" && version.trim().length > 0) {
				return version.trim();
			}
		} catch {
			// skip non-JSON or unrelated frames
		}
	}
	return null;
}
