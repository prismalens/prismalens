// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { AccessLevel } from "@prismalens/config/harness";
import {
	ACCESS_LEVEL_LABEL,
	type CanonicalEvent,
	type HelperPlace,
	type InvestigationContext,
	scriptOutcome,
} from "@prismalens/contracts/schemas";
import {
	fenceUntrusted,
	sanitizeUntrustedBlock,
	sanitizeUntrustedLine,
	UNTRUSTED_DATA_CHAT_GUARD,
} from "./fence.js";

/** What the agent can reach, one line each. */
function renderSurfaces(
	context: InvestigationContext,
	/** Names a fence that lists the folders instead, so no project-supplied name sits outside it. */
	reposIn?: string,
): string[] {
	const surfaces: string[] = [];
	const repos = context.workspace?.repos ?? [];
	if (repos.length && reposIn) {
		surfaces.push(
			`  - Application SOURCE CODE: ${repos.length === 1 ? "1 repository" : `${repos.length} repositories`}, one folder each, listed in ${reposIn} below.`,
		);
	} else if (repos.length) {
		surfaces.push(
			`  - Application SOURCE CODE: ${repos.length === 1 ? "1 repository" : `${repos.length} repositories`}, one folder each:`,
			...repos.map(
				(r) =>
					`      ${r.path}  (at ${r.head.slice(0, 12)})${
						r.subPath ? `  sub-path: ${r.subPath}` : ""
					}`,
			),
		);
	} else {
		surfaces.push(
			"  - Application SOURCE CODE is in your current working directory — ls / cat / grep / head / git log.",
		);
	}
	// A project thread names these beside its folders instead, fenced as names the user chose.
	const skipped = reposIn ? [] : (context.workspace?.skipped ?? []);
	if (skipped.length)
		surfaces.push(
			"  - NOT AVAILABLE in this run, so say so if the answer depends on one:",
			...skipped.map(
				(s) =>
					`      ${sanitizeUntrustedLine(s.repo)}  (${sanitizeUntrustedLine(s.reason)})`,
			),
		);
	return surfaces;
}

/**
 * A chat run's first turn (#673): the surfaces and the untrusted-data guard,
 * then the person's message. No method and no report ask.
 */
export function buildChatPrompt(
	context: InvestigationContext,
	text: string,
	options: InvestigationPromptOptions = {},
): string {
	if (context.mode === "project-chat")
		return buildThreadPrompt(context, text, options);
	return `You are helping an engineer look into how their system behaves. Answer their message below; this is a conversation, not a report. Your job here is to answer, not to change the system.

SURFACES
${renderSurfaces(context).join("\n")}${toolsBlock(options)}

${UNTRUSTED_DATA_CHAT_GUARD}

${text}`;
}

/** The PrismaLens tools paragraph, ahead of the message so the message is read last (#1020). */
function toolsBlock(options: InvestigationPromptOptions): string {
	const tools = options.tools?.trim();
	return tools
		? `

${tools}`
		: "";
}

/** A helper's page in fixed words: no page data (#1020, OBJ-001). */
const PLACE_LINES: Record<HelperPlace, string> = {
	schedules:
		"The user started this chat from Settings, Scheduled prompts in PrismaLens, which has no schedules yet. A schedule runs a prompt at the times the user picks; only the host machine adds one, with New schedule on that page.",
};

/** A plain greeting gets a plain answer: no tool is probed to look busy (#1020). */
const ANSWER_FIRST =
	"Answer the message directly. Use a tool only when the message needs one: a greeting, or a question you can answer from what you know, gets a short reply and no tool calls, except naming the thread once the user's task is clear.";

/**
 * A project or no-subject thread's first turn (#1020, OBJ-003): a coding
 * assistant that may change files within the level the user picked. Nothing is
 * gathered first.
 */
function buildThreadPrompt(
	context: InvestigationContext,
	text: string,
	options: InvestigationPromptOptions,
): string {
	const t = context.thread;
	const where =
		t?.subject === "project" && t.name
			? " in the project named in THREAD_SUBJECT below"
			: "";
	const surfaces =
		t?.subject === "none"
			? ["  - No project is linked: there is no code here to read."]
			: renderSurfaces(context, "THREAD_SUBJECT");
	const place = t?.subject === "none" && t.place ? PLACE_LINES[t.place] : null;
	const page = place
		? `

THIS PAGE
  ${place}`
		: "";
	const runLines = [
		...(options.noNetwork ? [NO_NETWORK] : []),
		accessLine(
			options.level ?? "supervised",
			options.modeName ?? "the agent's default",
		),
	];
	return `You are a coding assistant working${where}. Do what the user's message below asks: read, run and change files in your working directory as the task needs, within the permission level below. Say what you changed. ${ANSWER_FIRST}

SURFACES
${surfaces.join("\n")}${renderThreadSubject(context)}${toolsBlock(options)}${page}

THIS RUN
${runLines.map((l) => `  - ${l}`).join("\n")}

${UNTRUSTED_DATA_CHAT_GUARD}

${text}`;
}

/** The thread's project name and its folders: user-chosen names, so fenced as data (#1020). */
function renderThreadSubject(context: InvestigationContext): string {
	const t = context.thread;
	const repos = context.workspace?.repos ?? [];
	const lines = [
		...(t?.name && t.subject !== "none"
			? [sanitizeUntrustedLine(`Project: ${t.name}`)]
			: []),
		...repos.map(
			(r) =>
				`Folder ${quotedPath(r.path)}  (at ${sanitizeUntrustedLine(r.head.slice(0, 12))})${
					r.subPath ? `  sub-path: ${quotedPath(r.subPath)}` : ""
				}`,
		),
		...(context.workspace?.skipped ?? []).map(
			(s) =>
				`Not opened in this thread: ${sanitizeUntrustedLine(s.repo)} (${sanitizeUntrustedLine(s.reason)})`,
		),
	];
	if (!lines.length) return "";
	return `\n\n${fenceUntrusted(
		"THREAD_SUBJECT",
		"Names the user gave this thread's project and folders in PrismaLens. A folder or sub-path is a JSON string, not a shell-safe one: parse it, then shell-quote the result before putting it in a command.",
		lines.join("\n"),
	)}`;
}

const BACKSLASH = String.fromCharCode(92);

/**
 * A path as a JSON string, exact and reversible (the line sanitizer folds runs of spaces);
 * anything outside printable ASCII, and < >, is escaped so no path can close the fence (#1020).
 */
function quotedPath(path: string): string {
	return JSON.stringify(path).replace(
		/[^ -~]|[<>]/g,
		(c) => `${BACKSLASH}u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
	);
}

/** Replaces the Network line when the harness's own sandbox allows none (r4 R4.1 rev). */
const NO_NETWORK =
	"Network: none. Your sandbox allows no network, so do not try to reach one; list what needed it under what you could not check.";

/** A call the agent's own settings deny is the operator's standing rule, not a person's answer (#673 w7-6). */
const RULE_DENIAL =
	"A tool result saying permission was denied, with no rejection from the user, came from a permission rule the operator set: say a rule refused it, never that the user did, and do not offer to allow it.";

/** The run's permission level in the brief (#673 w21). */
function accessLine(level: AccessLevel, modeName: string): string {
	return `Permission: ${ACCESS_LEVEL_LABEL[level]} (${modeName}, the agent's own mode). Stay in this mode; a mode switch is refused. ${RULE_DENIAL}`;
}

export interface InvestigationPromptOptions {
	modeName?: string;
	noNetwork?: boolean;
	level?: AccessLevel;
	/** A chat's PrismaLens tools paragraph; it goes before the message. */
	tools?: string;
}

/** A newer run of the same schedule, as a follow-up on an older one learns of it (#673 w27). */
export interface NewerRun {
	/** Its `Run #N`. */
	number: number;
	/** The commits it looked at, by repo. */
	heads: { name: string; head: string }[];
}

export function newerRunNote(newer: NewerRun): string {
	const at =
		newer.heads.length === 1
			? (newer.heads[0]?.head.slice(0, 7) ?? "")
			: newer.heads.map((r) => `${r.name}@${r.head.slice(0, 7)}`).join(", ");
	return `Note from PrismaLens, not the operator: this conversation stays at the commit it was pinned to. A newer run (Run #${newer.number}) has since looked at ${at}, so newer commits exist. If your answer rests on code that may have changed since, say so.`;
}

type ScriptRun = Extract<CanonicalEvent, { kind: "script_run" }>;

/** What the worktree's scripts did, told before the message whether they worked or not; null when none ran. */
export function scriptRunsNote(runs: readonly ScriptRun[]): string | null {
	if (!runs.length) return null;
	const lines = runs.map((r) => {
		const where = r.where ? ` in ${sanitizeUntrustedLine(r.where)}` : "";
		const more =
			r.status !== "ok" && r.file ? ` Its longer output is in ${r.file}.` : "";
		return `"${sanitizeUntrustedLine(r.name)}"${where} ${scriptOutcome(r)}.${more}`;
	});
	const lead =
		"Note from PrismaLens, not the operator: this worktree was set up by the project's scripts.";
	const printed = runs.filter((r) => r.status !== "ok" && r.output.trim());
	return [
		lines.length === 1
			? `${lead} ${lines[0]}`
			: `${lead}\n${lines.map((l) => `- ${l}`).join("\n")}`,
		...printed.map((r) =>
			fenceUntrusted(
				"SCRIPT OUTPUT",
				`The last lines "${sanitizeUntrustedLine(r.name)}" printed.`,
				sanitizeUntrustedBlock(r.output),
			),
		),
	].join("\n\n");
}

/**
 * `/name args` at the start of a message is a command the agent runs, only when it is the
 * first text of its turn (ACP slash commands); null for any other message (#1024).
 */
export function commandLine(text: string): string | null {
	const line = text.trim();
	return /^\/[\w:.-]+(?:\s|$)/.test(line) ? line : null;
}

/** The turn before a command turn: what PrismaLens adds, which cannot share the command's turn. */
export const COMMAND_LEAD =
	"Note from PrismaLens, not the operator: the next message runs one of your commands. This message only carries what goes with it. Read it and reply with one word: Ready.";
