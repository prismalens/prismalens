// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The transcript spine's node kinds (#1020), from two mappings: an
 * ordinary tool call by what it names, and a PrismaLens tool by its name, whose
 * recorded output gives the outcome line. Anything else is an honest "tool".
 */
import {
	type AskTime,
	type CanonicalEvent,
	fileVerb,
	HARNESS_DATA_NOTE,
	plToolFace,
	plToolName,
	type ToolKind,
	workedSeconds,
} from "@prismalens/wire";
import { defineClosed } from "@prismalens/wire/registry";
import {
	ChartLine,
	CircleAlert,
	Crosshair,
	FilePen,
	FileText,
	Globe,
	History,
	type LucideIcon,
	PanelsTopLeft,
	Pin,
	TextSearch,
	Wrench,
} from "lucide-react";
import { CommandSign } from "@/components/kit/signs";
import { mcpTool } from "./command-text";
import { foldClassOf } from "./fold";
import { formatElapsed } from "./format-time";

export type NodeKind =
	| "command"
	| "read"
	| "edit"
	| "search"
	| "telemetry"
	| "knowledge"
	| "evidence"
	| "suspect"
	| "artifact"
	| "browse"
	| "failed"
	| "tool";

export const NODE_ICON: Record<NodeKind, LucideIcon> = {
	command: CommandSign,
	read: FileText,
	edit: FilePen,
	search: TextSearch,
	telemetry: ChartLine,
	knowledge: History,
	evidence: Pin,
	suspect: Crosshair,
	artifact: PanelsTopLeft,
	browse: Globe,
	failed: CircleAlert,
	tool: Wrench,
};

/** A PrismaLens tool's node by its registry kind (#1125); lookups and the rest read as knowledge. */
const KIND_NODE: Record<ToolKind, NodeKind> = {
	lookup: "knowledge",
	search: "knowledge",
	file: "read",
	publish: "artifact",
	thread: "knowledge",
	ask: "knowledge",
	watch: "knowledge",
	schedule: "knowledge",
	run: "knowledge",
	browse: "browse",
};

/** A PrismaLens tool's node: its record kind, or a knowledge lookup. */
export function gatewayNode(tool: string): NodeKind {
	const kind = plToolFace(tool)?.kind;
	return kind ? KIND_NODE[kind] : "knowledge";
}

const TELEMETRY_COMMAND =
	/\/api\/v1\/(query|query_range|rules|alerts|series)\b|\/loki\/api\/|\/api\/v2\/alerts\b/;
const TELEMETRY_TOOL = /prometheus|loki|metric|logs?\b|trace|promql|logql/i;

/** An ordinary call's node, from what it names: a command, a file verb, a search, or a tool. */
export function stepNode(call: {
	name: string;
	args: Record<string, unknown>;
	category?: string | null;
	gateway?: string | null;
}): NodeKind {
	if (call.gateway) return gatewayNode(call.gateway);
	const name = call.name.replace(/^`([\s\S]*)`$/, "$1").trim();
	const mcp = mcpTool(name);
	if (mcp)
		return TELEMETRY_TOOL.test(mcp.tool) || TELEMETRY_TOOL.test(mcp.server)
			? "telemetry"
			: "tool";
	const raw = call.args.command ?? call.args.cmd;
	const command = Array.isArray(raw) ? raw.join(" ") : raw;
	if (typeof command === "string" && command.trim())
		return TELEMETRY_COMMAND.test(command) ? "telemetry" : "command";
	if (call.category === "search") return "search";
	if (
		call.category === "file" ||
		typeof (call.args.path ?? call.args.file_path ?? call.args.filePath) ===
			"string"
	)
		return fileVerb(name) === "read" ? "read" : "edit";
	return "tool";
}

type HarnessCall = Extract<CanonicalEvent, { kind: "harness_tool_call" }>;

/**
 * The first line of what a PrismaLens tool returned, as plain text, at most 120 characters.
 * The data note leads every result, so it is skipped (the transcript shows it once), and so is raw JSON.
 */
export function outcomeLine(
	call: Pick<HarnessCall, "output" | "isError">,
): string | null {
	const line = (call.output ?? "")
		.split("\n")
		.map((l) =>
			Array.from(l, (ch) => {
				const code = ch.charCodeAt(0);
				return code < 32 || code === 127 ? " " : ch;
			})
				.join("")
				.trim(),
		)
		.find((l) => l && l !== HARNESS_DATA_NOTE);
	if (!line || /^[[{]/.test(line)) return call.isError ? "Failed" : null;
	return line.length > 120 ? `${line.slice(0, 119)}…` : line;
}

export interface GatewayMatch {
	/** An ordinary call that is a PrismaLens tool, and the record of that call. */
	byCall: Map<string, HarnessCall>;
	/** Recorded PrismaLens calls no ordinary call carries, by `branchId-seq`. */
	unmatched: Set<string>;
}

/** Pairs each PrismaLens call with the agent's own call of it, in order, by server and name. */
export function matchGateway(events: readonly CanonicalEvent[]): GatewayMatch {
	const calls = events.filter(
		(e): e is HarnessCall => e.kind === "harness_tool_call",
	);
	const servers = new Set(calls.map((c) => c.server));
	const used = new Set<HarnessCall>();
	const byCall = new Map<string, HarnessCall>();
	for (const e of events) {
		if (e.kind !== "agent_step") continue;
		for (const c of e.toolCalls) {
			if (byCall.has(c.toolCallId)) continue;
			const mcp = mcpTool(c.name.replace(/^`([\s\S]*)`$/, "$1"));
			if (!mcp || !servers.has(mcp.server)) continue;
			// A deferred call is recorded under its target, marked `via: "tools_call"`.
			const target =
				plToolName(mcp.tool) === "pl_tools_call" &&
				typeof c.args.name === "string"
					? plToolName(c.args.name)
					: null;
			const open = calls.filter((h) => !used.has(h) && h.server === mcp.server);
			// A refused wrapper is recorded as `pl_tools_call` itself, with no `via` and the target in its input.
			const refused = (h: HarnessCall) =>
				plToolName(h.name) === "pl_tools_call" && !h.via;
			const call = target
				? (open.find(
						(h) =>
							refused(h) &&
							plToolName(
								String((h.input as { name?: unknown } | undefined)?.name),
							) === target,
					) ??
					open.find(
						(h) => h.via === "tools_call" && plToolName(h.name) === target,
					) ??
					open.find(refused))
				: open.find((h) => plToolName(h.name) === plToolName(mcp.tool));
			if (!call) continue;
			used.add(call);
			byCall.set(c.toolCallId, call);
		}
	}
	return {
		byCall,
		unmatched: new Set(
			calls.filter((c) => !used.has(c)).map((c) => `${c.branchId}-${c.seq}`),
		),
	};
}

/** A suspect's status, as the agent wrote it. */
export function statusWord(status: string): string {
	return status.charAt(0).toUpperCase() + status.slice(1);
}

export interface TurnFold {
	key: string;
	/** Where the fold's row sits: before the first item it hides. */
	at: number;
	hidden: number[];
	seconds: number | null;
	/** The turn's span: its message's index, and the index past its last item. */
	start: number;
	end: number;
}

/** A message that begins a turn: one still queued hasn't, and one the agent took while it worked belongs to the turn it is in. */
export const startsTurn = (it: {
	kind: string;
	state?: string;
	midTurn?: boolean;
}): boolean => it.kind === "operator" && it.state !== "queued" && !it.midTurn;

interface FoldItem {
	waits?: AskTime[];
	kind: string;
	key: string;
	/** A lane-drawn item's event, whose kind classes it. */
	event?: { kind: string };
	at?: string | null;
	until?: string | null;
	text?: string;
	state?: string;
	midTurn?: boolean;
	/** When a message's turn did its last work. */
	ended?: string;
}

const ms = (t?: string | null) => (t ? new Date(t).getTime() : Number.NaN);

/** A read item that keeps the narration just before it open: an ask, a stop, a notice. */
const HOLDS = new Set(["ask", "choice", "line", "end", "divider", "outcome"]);

/**
 * Each finished turn's work behind one row (#1101 cat 12 item 6): a turn is what follows
 * one of your messages; only `work` items fold (`FOLD`). Its last words are the answer and
 * stay out, and so does the last narration before an ask or a stop, unless `focus` asks.
 */
export function turnFolds(
	items: readonly FoldItem[],
	live: boolean,
	focus = false,
	/** The items are a whole conversation, so one without your message (a sub-agent's) is a turn too. */
	whole = false,
): TurnFold[] {
	const folds: TurnFold[] = [];
	const starts = items.flatMap((it, i) => (startsTurn(it) ? [i] : []));
	if (whole && starts.length === 0) starts.push(-1);
	for (let n = 0; n < starts.length; n++) {
		const start = starts[n] as number;
		const next = starts[n + 1];
		const end = next ?? items.length;
		if (next === undefined && live) continue;
		let answer = -1;
		for (let i = end - 1; i > start; i--)
			if (items[i]?.kind === "prose" && items[i]?.text) {
				answer = i;
				break;
			}
		const kept = new Set([answer]);
		if (!focus) {
			let said = -1;
			for (let i = start + 1; i < end; i++) {
				const k = items[i]?.kind;
				if (k === "prose") said = i;
				else if (k && HOLDS.has(k) && said >= 0) {
					kept.add(said);
					said = -1;
				}
			}
		}
		const hidden: number[] = [];
		for (let i = start + 1; i < end; i++) {
			const it = items[i];
			if (it && !kept.has(i) && foldClassOf(it) === "work") hidden.push(i);
		}
		// Words and thinking alone are no work to fold: a turn needs a step behind its row.
		if (
			hidden.every((i) => {
				const kind = items[i]?.kind;
				return kind === "prose" || kind === "thought";
			})
		)
			continue;
		const from = ms(items[start]?.at);
		let to = ms(items[start]?.ended);
		// A recorded end stands: a line the next message's opening drew is not this turn's work.
		for (let i = Number.isNaN(to) ? start + 1 : end; i < end; i++) {
			for (const t of [ms(items[i]?.until), ms(items[i]?.at)])
				if (!Number.isNaN(t) && (Number.isNaN(to) || t > to)) to = t;
		}
		folds.push({
			key: `fold-${items[start]?.key ?? "start"}`,
			at: hidden[0] as number,
			hidden,
			seconds:
				Number.isNaN(from) || Number.isNaN(to)
					? null
					: workedSeconds(from, to, items[start]?.waits),
			start,
			end,
		});
	}
	return folds;
}

/** A run of work rows longer than this keeps its ends and folds its middle (#1101 agent.runaway). */
const RUN_OVER = 16;
const RUN_KEEP = 3;

export interface RunFold {
	key: string;
	/** Named by its last hidden row, which a page loaded above leaves in place; either key opens it. */
	endKey: string;
	/** Where the fold's row sits: before the first item it hides. */
	at: number;
	hidden: number[];
	/** Tool calls among the hidden rows. */
	steps: number;
}

/**
 * Long unbroken runs of work and words, as a looping agent leaves (#1101 cat 9): the first
 * and last rows stay, the middle folds behind one row. A message, an end or a failure breaks a run.
 */
export function runFolds(
	items: readonly (FoldItem & { count?: number; failed?: number | boolean })[],
): RunFold[] {
	const folds: RunFold[] = [];
	let run: number[] = [];
	const close = () => {
		if (run.length > RUN_OVER) {
			const hidden = run.slice(RUN_KEEP, -RUN_KEEP);
			folds.push({
				key: `run-${items[hidden[0] as number]?.key}`,
				endKey: `run-end-${items[hidden.at(-1) as number]?.key}`,
				at: hidden[0] as number,
				hidden,
				steps: hidden.reduce(
					(n, i) =>
						n + (items[i]?.kind === "tools" ? (items[i]?.count ?? 0) : 0),
					0,
				),
			});
		}
		run = [];
	};
	items.forEach((it, i) => {
		if (foldClassOf(it) === "work" && !it.failed) run.push(i);
		else close();
	});
	close();
	return folds;
}

/** `Worked for 4m 12s`. Under a second, or with no times, there is none: "0s" reads as broken (#1101). */
export function workedLabel(seconds: number | null): string | null {
	return seconds !== null && seconds >= 1
		? `Worked for ${formatElapsed(seconds)}`
		: null;
}

/** The tool views as a closed kind: each PrismaLens tool kind's transcript node (#1125). */
export const toolViews = defineClosed(
	"toolView",
	Object.keys(KIND_NODE) as ToolKind[],
	KIND_NODE,
);
