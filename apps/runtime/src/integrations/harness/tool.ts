// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { createHash } from "node:crypto";
import {
	type ActRule,
	type AskAction,
	PL_TOOLS,
	type PlToolName,
	THREAD_SUBJECTS,
	type ThreadSubjectKind,
	type ToolAccess,
} from "@prismalens/wire/schemas";
import { z } from "zod";
import type {
	ReviewedAction,
	ThreadFolder,
} from "../../agents/engine/index.js";

/** At most 46 characters and never `__`, which agents use to join server and tool names. */
export const HARNESS_TOOL_NAME = /^[a-z][a-z0-9_]{2,45}$/;

/** What a tool may do: its registry `access` (#1125). */
export type HarnessEffect = ToolAccess;

export type HarnessGroup = "core" | "knowledge" | "record";

/**
 * Where a tool works (#1020): the thread subjects whose data it reads. A run's view is
 * derived from this, so no offered tool always fails.
 */
export interface HarnessServes {
	subjects: readonly ThreadSubjectKind[];
	/** Also served to any member of a thread tree, whatever its subject (#1024). */
	tree?: true;
	/** Agents whose own tool already does this through the client (e.g. a question by elicitation). */
	notFor?: readonly string[];
	/** Its asks are answered in the ask dock: offered only to a scope that says the dock exists. */
	dock?: true;
}

/** Every subject: tools that need nothing but the run itself. */
export const EVERY_SUBJECT: readonly ThreadSubjectKind[] = THREAD_SUBJECTS;

/** What a run is: its subject; unknown keeps every tool. */
export interface HarnessScope {
	subject?: ThreadSubjectKind;
	/** The run is a member of a thread tree (#1024). */
	tree?: boolean;
	/** False for a run nobody can answer; unknown keeps every tool. */
	attended?: boolean;
	/** A scheduled run whose every ask waits for a person, whatever its level (#1020). */
	waitForAsks?: boolean;
	/** The agent the run is in. */
	agent?: string;
	/** The UI can answer a tool's question or secret ask. */
	dock?: boolean;
}

/** The tools a run's scope can use; replay reads recorded events, not this. */
export function servedTo(
	tools: readonly HarnessTool[],
	{ subject, tree, agent, dock }: HarnessScope,
): readonly HarnessTool[] {
	return tools.filter(
		(t) =>
			(!subject ||
				t.serves.subjects.includes(subject) ||
				(!!tree && !!t.serves.tree)) &&
			(!agent || !t.serves.notFor?.includes(agent)) &&
			(!t.serves.dock || dock === true),
	);
}

/** The fixed failure codes every tool answers with; the agent reads `next`. */
export const FAILURE_CODES = [
	"invalid_input",
	"not_found",
	"disabled",
	"run_ended",
	"timeout",
	"internal",
	// A configured cap refused it; `next` names the cap and its Settings row (#1024).
	"limit_reached",
	// The name fits more than one thing the caller may see.
	"ambiguous",
	// The same request id came with other arguments.
	"request_id_conflict",
	// A connected app's own limits refused it: signed out, look only, or a level above its own.
	"off",
	"view_only",
	"above_level",
	// The thread can't take a message now: its turn runs, or the user is done with it.
	"busy",
	"settled",
	// What the user's own start or message would have been told.
	"refused",
] as const;
export type FailureCode = (typeof FAILURE_CODES)[number];

export interface Failure {
	failure: { error: FailureCode; message: string; next: string };
}

export const fail = (
	error: FailureCode,
	message: string,
	next: string,
): Failure => ({ failure: { error, message, next } });

export const isFailure = (r: unknown): r is Failure =>
	typeof r === "object" && r !== null && "failure" in r;

export interface ToolImage {
	/** Base64, without a data: prefix. */
	data: string;
	mimeType: "image/png" | "image/jpeg";
}

export interface ToolSuccess {
	value: unknown;
	/** What the agent reads in place of `value` as JSON. */
	text?: string;
	/** Exact values scrubbed from the serialised result. */
	secrets?: readonly string[];
	/** Sent to the agent beside the text, never recorded with the call. */
	images?: readonly ToolImage[];
}

export type ToolOutcome = ToolSuccess | Failure;

/** What every tool receives; a `record` tool's data port is bound to `runId` too. */
export interface ToolContext {
	/** The bearer's run; a tool's input never names one. */
	runId: string;
	signal: AbortSignal;
	/** Set once the person allowed this call: what `askFirst` pinned when they were asked. */
	approved?: Readonly<Record<string, string>>;
	/** Set when `unasked` let the call through: it may do only what needs nobody's word. */
	unasked?: true;
}

/** A call read as the action it takes, and where. */
export interface ToolReading {
	action: ReviewedAction;
	folder: ThreadFolder;
}

/** What the approval card says and what it holds the call to. */
export interface AskedCall {
	title: string;
	/** What the card draws. */
	action?: AskAction;
	/** Shown under the title when there is no `action`. */
	detail?: string;
	/** Facts the call must still find when it runs, such as the commit. */
	pins?: Record<string, string>;
}

export interface HarnessTool<
	S extends z.ZodObject = z.ZodObject,
	E extends HarnessEffect = HarnessEffect,
> {
	name: string;
	title: string;
	description: string;
	group: HarnessGroup;
	effect: E;
	serves: HarnessServes;
	/** `z.object({})` for no arguments; never a run id, which comes from the bearer. */
	input: S;
	/** How long one call may run; the registry's default when absent. */
	timeoutMs?: number;
	/** `open`: it reaches the web as the user, such as the host browser (#1061). */
	world?: "open";
	/**
	 * It runs code the agent wrote. It is left out of the auto-allowed list, so the run's
	 * permission level answers it as it answers a shell command (#1061).
	 */
	runsCode?: true;
	/** Who allows an `act` call; with `level`, `executeTool` runs it only through the run's gate. */
	rule?: ActRule;
	/** `rule: "level"`: the lowest level that runs it without asking; `full-access` when absent. */
	runsAt?: "auto";
	/** `rule: "level"`: true when this call needs nobody's word at any level, such as stopping a thread the run started. */
	unasked?(input: z.output<S>, ctx: ToolContext): Promise<boolean>;
	/** `rule: "level"`: what the call does, for the rules Auto answers a shell command by; without it Auto asks. */
	reads?(input: z.output<S>, ctx: ToolContext): Promise<ToolReading | null>;
	/** `rule: "level"`: checks the call before anyone is asked, and says what they are asked. */
	askFirst?(input: z.output<S>, ctx: ToolContext): Promise<AskedCall | Failure>;
	/** `rule: "level"`: one line for the agent once an allowed call ran. */
	done?(value: unknown): string;
	/** `rule: "level"`: it takes the thread's gate itself, so its approval must not hold it. */
	takesGate?: true;
	run(input: z.output<S>, ctx: ToolContext): Promise<ToolOutcome>;
}

/** Keeps a tool's `run` typed by its own input and effect. */
export function defineHarnessTool<
	S extends z.ZodObject,
	E extends HarnessEffect,
>(tool: HarnessTool<S, E>): HarnessTool {
	return tool as unknown as HarnessTool;
}

/** A `pl_*` tool's name, title, description and access, read from the registry (#1125). */
export function registered<N extends PlToolName>(name: N) {
	const d = PL_TOOLS[name];
	return {
		name: d.name,
		title: d.title,
		description: d.describe,
		effect: d.access,
		...(d.rule ? { rule: d.rule } : {}),
	};
}

export class HarnessToolRefused extends Error {}

/**
 * MCP annotations follow from the level; a tool never sets its own. A `record` tool writes
 * only PrismaLens's record of this run, never the user's systems, so it is read-only too and
 * agents that approve by the hint let a read-only run record (#930). An `act` tool changes
 * PrismaLens's threads, never the user's systems, and only once the user approves. An
 * open-world tool (#1061) reaches the web as the user: one that acts or runs code may destroy.
 */
export function annotationsFor(
	effect: HarnessEffect,
	world?: "open",
	runsCode?: boolean,
): {
	readOnlyHint: boolean;
	destructiveHint?: boolean;
	openWorldHint: boolean;
} {
	if (world === "open")
		return effect === "read" && !runsCode
			? { readOnlyHint: true, openWorldHint: true }
			: { readOnlyHint: false, destructiveHint: true, openWorldHint: true };
	if (effect === "act")
		return {
			readOnlyHint: false,
			destructiveHint: false,
			openWorldHint: false,
		};
	return { readOnlyHint: true, openWorldHint: false };
}

type JsonSchemaObject = { type: "object"; [k: string]: unknown };

export const inputSchemaOf = (tool: HarnessTool): JsonSchemaObject =>
	z.toJSONSchema(tool.input, { io: "input" }) as JsonSchemaObject;

/** Which input shape a recorded call was made with. */
export const schemaHashOf = (tool: HarnessTool): string =>
	createHash("sha256")
		.update(JSON.stringify(inputSchemaOf(tool)))
		.digest("hex")
		.slice(0, 16);
