// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	type CallEnd,
	type CallWork,
	type CanonicalEvent,
	callWork,
	fileVerb,
	humanizeTool,
	plToolName,
	type StreamToolResult,
} from "@prismalens/contracts";
import { plArgsLine, plLabel } from "@/lib/pl-tools";
import { commandText, mcpTool, shortPath } from "@/lib/report-view";
import {
	matchGateway,
	type NodeKind,
	outcomeLine,
	stepNode,
} from "@/lib/spine";
import { isSubagentStep } from "@/lib/subagents";
import {
	type EditChange,
	type EditStat,
	editChange,
	editStat,
} from "@/lib/turn-summary";

const DELEGATE_TOOL = /^(task|agent|delegate)/i;

export type StepKind = "command" | "file";

/** One numbered tool call (#811): the transcript's step card and the panel's Steps row. */
export interface RunStep {
	n: number;
	callId: string;
	/** What the step was for, when the agent said; else the command itself. */
	title: string;
	/** The command or path, workspace paths read as `repo/`. */
	command: string;
	/** What follows the verb on the line: the path, command, pattern, URL or tool, never the verb again. */
	subject?: string;
	kind: StepKind;
	/** The spine node it draws as (#1020): command, read, edit, search, a PrismaLens tool, or tool. */
	node?: NodeKind;
	/** A PrismaLens tool's outcome, the first line it returned; null for any other call. */
	outcome?: string | null;
	/** A PrismaLens tool call: the header names it by `title`, never the raw call. */
	gateway?: boolean;
	/** Lines an edit call added and removed, from its arguments (#1101 cat 9). */
	edit?: EditStat | null;
	/** What that edit proposed; its lines are worked out only when the step opens. */
	change?: EditChange;
	/** The HTML page the call wrote or was handed to show. */
	html?: string;
	/** A PrismaLens tool's current name and its arguments as one line (#1101 cat 9). */
	pl?: { name: string; args: string | null };
	/** The run's first PrismaLens step: it shows the data note every result carries, once (#1020). */
	dataNote?: boolean;
	/** The call named a shell command, so it can be copied or staged in the terminal. */
	shell?: boolean;
	/** The shell command as it ran, for Copy and Run in terminal; `command` is display text. */
	run?: string;
	verb: string;
	ok: boolean | null;
	/** The turn ended with the call unanswered. */
	unfinished: boolean;
	output: string | null;
	/** The recorder kept only the start of the output. */
	cut?: true;
	at: string;
	/** Seconds from the call to its result. */
	took: number | null;
	/** The call's input, for a tool that names no command or path (an MCP tool, #673 w5-41). */
	input: string | null;
	/** The file a file tool named, as the agent wrote it, and the line it started at. */
	path?: string | null;
	line?: number | null;
	/** What the turn's row counts it as, with its result; absent for a PrismaLens tool. */
	work?: { call: CallWork; end?: CallEnd };
}

const FILE_WORD = {
	read: "Read",
	write: "Wrote",
	edit: "Edited",
	delete: "Deleted",
	move: "Moved",
} as const;

const FETCH = /^`?(web_?fetch|fetch|http_?get|curl_url)`?$/i;

function verbOf(
	result: StreamToolResult | null,
	name: string,
	args: Record<string, unknown>,
	unfinished: boolean,
): string {
	if (!result) return unfinished ? "Not finished" : "Running";
	if (!result.ok) return "Failed";
	if (mcpTool(name.replace(/^`([\s\S]*)`$/, "$1"))) return "Used";
	if (result.toolCategory === "file") return FILE_WORD[fileVerb(name)];
	if (result.toolCategory === "search") return "Searched";
	if (
		FETCH.test(name.trim()) ||
		(typeof args.url === "string" && !args.command)
	)
		return "Fetched";
	return "Ran";
}

const str = (v: unknown) =>
	typeof v === "string" && v.trim() ? v.trim() : null;

/**
 * The words after the verb: a file's path, a command, a search's pattern, a fetch's URL,
 * an MCP tool by name. A subject that still opens with the verb loses it ("Read read x").
 */
export function stepSubject(
	name: string,
	args: Record<string, unknown>,
	verb: string,
	fallback: string,
	cwd?: string | null,
): string {
	const bare = name.replace(/^`([\s\S]*)`$/, "$1").trim();
	const mcp = mcpTool(bare);
	const subject =
		(mcp && `${humanizeTool(mcp.tool)} (${mcp.server})`) ||
		str(args.command ?? args.cmd) ||
		str(args.path ?? args.filePath ?? args.file_path) ||
		str(args.pattern ?? args.query ?? args.glob ?? args.regex) ||
		str(args.url) ||
		fallback;
	const short = shortPath(subject, cwd);
	const lead = new RegExp(`^(${verb}|${fileVerb(bare)})\\s+`, "i");
	return short.replace(lead, "");
}

/** A tool's output without the Markdown fences the agent wrapped it in. */
export function unfence(text: string): string {
	return text.replace(/```[\w-]*[ \t]*\n|```/g, "").trim();
}

function describe(args: Record<string, unknown>): string | null {
	const d = args.description;
	return typeof d === "string" && d.trim() ? d.trim() : null;
}

/**
 * Every tool call in the order the agent made it, numbered from 1 (#811):
 * `evidence.toolCallId` and `#step-N` resolve through `n`. Delegations are not steps.
 */
export function deriveSteps(
	events: readonly CanonicalEvent[],
	opts: {
		cwd?: string | null;
		ended?: boolean;
		/** Tool calls before a window's first event: step numbers stay the whole run's (#1101). */
		stepsBefore?: number;
	} = {},
): RunStep[] {
	const calls = new Map<
		string,
		{ name: string; args: Record<string, unknown>; at: string }
	>();
	const order: string[] = [];
	const results = new Map<
		string,
		{ result: StreamToolResult; at: string; seq: number }
	>();
	const delegated = new Set<string>();
	const gateway = matchGateway(events);
	for (const e of events) {
		// A sub-agent's steps are its own, shown in its view (#1025).
		if (isSubagentStep(e)) continue;
		if (e.kind === "agent_step") {
			for (const c of e.toolCalls) {
				if (DELEGATE_TOOL.test(c.name)) delegated.add(c.toolCallId);
				if (delegated.has(c.toolCallId)) continue;
				const known = calls.get(c.toolCallId);
				// The call again with the command it opened without (#820): same step, now named.
				if (known) {
					if (Object.keys(c.args).length > 0)
						calls.set(c.toolCallId, { ...known, name: c.name, args: c.args });
					continue;
				}
				calls.set(c.toolCallId, { name: c.name, args: c.args, at: e.ts });
				order.push(c.toolCallId);
			}
		} else if (e.kind === "tool_result") {
			const id = e.result.toolCallId;
			if (delegated.has(id) || DELEGATE_TOOL.test(e.result.name)) continue;
			results.set(id, { result: e.result, at: e.ts, seq: e.seq });
			if (!calls.has(id)) {
				calls.set(id, { name: e.result.name, args: {}, at: e.ts });
				order.push(id);
			}
		}
	}
	const noted = order.find((id) => gateway.byCall.has(id));
	return order.map((callId, i) => {
		const call = calls.get(callId) as {
			name: string;
			args: Record<string, unknown>;
			at: string;
		};
		const done = results.get(callId) ?? null;
		const result = done?.result ?? null;
		const source =
			result?.source ?? `${call.name}(${JSON.stringify(call.args)})`;
		const command = commandText(source, opts.cwd);
		const raw = call.args.command ?? call.args.cmd;
		const shell =
			typeof raw === "string" &&
			raw.trim() !== "" &&
			!mcpTool(call.name.replace(/^`([\s\S]*)`$/, "$1"));
		const unfinished = !result && !!opts.ended;
		const output = result
			? unfence(
					result.ok
						? result.preview
						: result.error || result.preview || "no output",
				)
			: null;
		const recorded = gateway.byCall.get(callId);
		const plInput = recorded?.input ?? call.args;
		const plain = recorded
			? plLabel(
					recorded.name,
					plInput,
					recorded.isError || result?.ok === false
						? "failed"
						: result || recorded.output !== undefined
							? "done"
							: unfinished
								? "failed"
								: "running",
				)
			: undefined;
		return {
			n: (opts.stepsBefore ?? 0) + i + 1,
			callId,
			...workFields(callId, call, done),
			node: stepNode({
				name: call.name,
				args: call.args,
				category: result?.toolCategory,
				gateway: recorded?.name,
			}),
			outcome: recorded ? outcomeLine(recorded) : null,
			...(recorded
				? {
						gateway: true,
						pl: { name: plToolName(recorded.name), args: plArgsLine(plInput) },
					}
				: {}),
			...(callId === noted ? { dataNote: true } : {}),
			input: inputOf(call.name, call.args),
			...htmlOf(call.args),
			...fileOf(call.args),
			...(recorded
				? {}
				: (() => {
						const edit =
							fileVerb(call.name) === "read" && !call.args.patch
								? null
								: editStat(fileOf(call.args).path, call.args);
						const change = edit && editChange(call.args);
						return edit ? { edit, ...(change ? { change } : {}) } : {};
					})()),
			title: plain ?? describe(call.args) ?? command,
			command,
			kind:
				result?.toolCategory === "file" || result?.toolCategory === "search"
					? "file"
					: "command",
			shell,
			...(shell && typeof raw === "string" ? { run: raw.trim() } : {}),
			verb: verbOf(result, call.name, call.args, unfinished),
			subject: stepSubject(
				call.name,
				call.args,
				verbOf(result, call.name, call.args, unfinished),
				command,
				opts.cwd,
			),
			ok: result ? result.ok : null,
			unfinished,
			output: output ? shortPath(output, opts.cwd) : null,
			...(result && keptOnlyStart(result) ? { cut: true as const } : {}),
			at: call.at,
			took: done
				? Math.max(
						0,
						(new Date(done.at).getTime() - new Date(call.at).getTime()) / 1000,
					)
				: null,
		};
	});
}

/** An agent's cut preview in a record from before `cut` was written; a workspace's setup keeps more. */
const OLD_CUT_CHARS = 4001;
const keptOnlyStart = (r: StreamToolResult) =>
	r.cut ??
	(r.name !== "workspace_setup" &&
		r.preview.length === OLD_CUT_CHARS &&
		r.preview.endsWith("…"));

function workFields(
	id: string,
	call: { name: string; args: Record<string, unknown> },
	done: { result: StreamToolResult; seq: number } | null,
): Pick<RunStep, "work"> {
	const work = callWork({ toolCallId: id, name: call.name, args: call.args });
	if (!work) return {};
	if (!done) return { work: { call: work } };
	const { result, seq } = done;
	const category = result.toolCategory ?? null;
	return { work: { call: work, end: { id, ok: result.ok, category, seq } } };
}

/** The path a file tool named and the line it started at (`offset`, `line`). */
function fileOf(args: Record<string, unknown>): {
	path: string | null;
	line: number | null;
} {
	const path = args.path ?? args.filePath ?? args.file_path;
	const at = args.offset ?? args.line ?? args.start_line;
	const line = typeof at === "number" && at >= 1 ? Math.floor(at) : null;
	return { path: typeof path === "string" ? path : null, line };
}

/** A tool's arguments as indented JSON when they name no command or path. */
/** A page's HTML under any tool's `html`, or the content of an `.html` file it wrote. */
function htmlOf(args: Record<string, unknown>): { html?: string } {
	const path = args.path ?? args.filePath ?? args.file_path;
	const html =
		args.html ??
		(typeof path === "string" && /\.html?$/i.test(path) ? args.content : null);
	return typeof html === "string" && html.trim() ? { html } : {};
}

function inputOf(name: string, args: Record<string, unknown>): string | null {
	if (Object.keys(args).length === 0) return null;
	if (/^`?mcp__/.test(name)) return json(args);
	const command = args.command ?? args.cmd;
	const path = args.path ?? args.filePath ?? args.file_path;
	if (typeof command === "string" || Array.isArray(command)) return null;
	if (typeof path === "string") return null;
	return json(args);
}

function json(args: Record<string, unknown>): string | null {
	try {
		return JSON.stringify(args, null, 2).slice(0, 2000);
	} catch {
		return null;
	}
}

const EXIT = /\bexit(?:ed)?(?: with)?(?: code| status)?:?\s+\(?(-?\d+)\b/i;

/** A failed command's exit code from its output ("exit code 2", "exited with code 127"); null for 0 or none. */
export function exitCode(
	step: Pick<RunStep, "ok" | "node" | "output">,
): number | null {
	if (step.ok !== false || (step.node ?? "command") !== "command") return null;
	const m = EXIT.exec(step.output ?? "");
	const code = m ? Number(m[1]) : 0;
	return code === 0 ? null : code;
}

/** `0.4s`, `12s`, `2m 05s`: a step is usually under a second. */
export function stepTook(seconds: number | null): string {
	if (seconds === null) return "";
	if (seconds < 10) return `${seconds.toFixed(1)}s`;
	if (seconds < 60) return `${Math.round(seconds)}s`;
	const s = Math.round(seconds);
	return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
}

/** The step a tool call id is, for evidence links (`evidence.toolCallId`). */
export function stepOfCall(steps: readonly RunStep[]): Map<string, number> {
	return new Map(steps.map((s) => [s.callId, s.n]));
}

/** `#step-4` in the URL, as a step number. */
export function stepFromHash(hash: string): number | null {
	const m = /^#?step-(\d+)$/.exec(hash);
	return m ? Number(m[1]) : null;
}

const cite = (s: string) =>
	s
		.toLowerCase()
		.replace(/[`'"“”]/g, "")
		.replace(/\brepo\//g, "")
		.replace(/\s+/g, " ")
		.trim();

/** A file (`config.py`) or a slashed path (`/api/v1/rules`) a source names. */
const PATH =
	/[\w.-]+(?:\/[\w.-]+)*\.[a-z][a-z0-9]{0,5}\b|\/?[\w.-]+(?:\/[\w.-]+){2,}/g;
/** Below this, a shared run of characters is chance, not the same command. */
const SHARED_MIN = 24;

function shared(a: string, b: string): number {
	let best = 0;
	const prev = new Array<number>(b.length + 1).fill(0);
	for (let i = 1; i <= a.length; i++) {
		let diag = 0;
		for (let j = 1; j <= b.length; j++) {
			const up = prev[j] ?? 0;
			prev[j] = a[i - 1] === b[j - 1] ? diag + 1 : 0;
			best = Math.max(best, prev[j] ?? 0);
			diag = up;
		}
	}
	return best;
}

/**
 * The step an evidence item came from (#673 w5-16): its own call id, else the
 * step whose command or file its `source` names. The agent cannot see call ids,
 * so most items arrive with none.
 */
export function evidenceStep(
	e: { toolCallId?: string | null; source: string },
	steps: readonly RunStep[],
): number | undefined {
	const own = e.toolCallId
		? steps.find((s) => s.callId === e.toolCallId)
		: undefined;
	if (own) return own.n;
	const src = cite(e.source);
	const paths = src.match(PATH) ?? [];
	// `api/config.py:28 (git show 097fc82)`: each clause can name a command on its own.
	const clauses = src
		.split(/[;,()]| and /)
		.map((c) => c.trim())
		.filter((c) => c.length >= 10 && c.includes(" "));
	let best: { n: number; score: number } | undefined;
	for (const s of steps) {
		if (s.ok === false) continue;
		const cmd = cite(s.command);
		let score = 0;
		if (cmd.length >= 4 && src.includes(cmd)) score = cmd.length + 3000;
		else if (src.length >= 8 && cmd.includes(src)) score = src.length + 3000;
		for (const c of clauses)
			if (cmd.includes(c)) score = Math.max(score, c.length + 2000);
		for (const p of paths)
			if (cmd.includes(p)) score = Math.max(score, p.length + 1000);
		if (!score) {
			const run = shared(src, cmd);
			if (run >= SHARED_MIN) score = run;
		}
		if (score > (best?.score ?? 0)) best = { n: s.n, score };
	}
	return best?.n;
}

/** The Steps tab's filters (#811). */
export type StepFilter = "all" | "command" | "file" | "failed";

export function filterSteps(steps: RunStep[], filter: StepFilter): RunStep[] {
	if (filter === "all") return steps;
	if (filter === "failed") return steps.filter((s) => s.ok === false);
	return steps.filter((s) => s.kind === filter);
}
