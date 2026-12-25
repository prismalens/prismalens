// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * What a turn's own tool calls did, counted once for the server's folded turns and the
 * page's live ones, so a turn's row reads the same before and after a reload.
 */
import type { PermissionAskOutcome } from "./asks.js";
import type { CanonicalEvent } from "./investigation.js";
import { isPlServerName } from "./investigation-values.js";
import { plToolFace } from "./tool-labels-values.js";

export type FileVerb = "read" | "write" | "edit" | "delete" | "move";

const FILE_VERBS: [RegExp, FileVerb][] = [
	[/^(write|create)(?![a-z])/i, "write"],
	[/^(edit|multiedit|str_replace|replace|patch)(?![a-z])/i, "edit"],
	[/^(delete|remove|rm)\b/i, "delete"],
	[/^(move|rename|mv)\b/i, "move"],
];

/** What a file tool did, from its name ("Write /tmp/x", "edit"); a read unless it says otherwise (#673). */
export function fileVerb(name: string): FileVerb {
	const word = name.trim().replace(/^`/, "");
	return FILE_VERBS.find(([test]) => test.test(word))?.[1] ?? "read";
}

/** A call that starts a sub-agent, which has its own row and its own steps. */
export const DELEGATE_CALL = /^(task|agent|delegate)/i;

/** A turn's row travels with every window: how many names it carries, and how long each may be. */
export const DID_NAMES = 2;
export const DID_NAME_CHARS = 80;

/** `edited` and `read` count files, the rest count calls. */
export interface TurnDid {
	/** The first edited files, by file name and never by path, or what the turn's only call was for. */
	names?: string[];
	agents: number;
	edited: number;
	ran: number;
	read: number;
	searched: number;
	used: number;
	/** Failed calls that the same call, finished later, made good; absent for none. */
	fixed?: number;
}

/** One call, as light as its count needs: what it is before its result, and the file it names. */
export interface CallWork {
	id: string;
	did: Exclude<keyof TurnDid, "names" | "fixed">;
	/** Equal for each try of one command, one change or one file's read; null when nothing names it. */
	same: string | null;
	/** The file's name, or the agent's own words for the call. */
	label: string | null;
	/** Its result's category decides; a call naming a command or another server's tool is settled. */
	open: boolean;
	verb: "edited" | "read";
	path: string | null;
	/** The call came with its arguments; one announced without them is named by a later one. */
	named: boolean;
}

/** A call's result, as light as its count needs. */
export interface CallEnd {
	id: string;
	ok: boolean;
	category: string | null;
	/** Its event's place in the record: results count in the order they came back. */
	seq: number;
}

/** Where a change was looked for, not what it was: a retry often corrects only these. */
const LOOKED_FOR: ReadonlySet<string> = new Set([
	"old_string",
	"old_str",
	"oldString",
	"oldText",
	"replace_all",
	"replaceAll",
	"description",
]);

// Kept for every call of a thread, so a long text is held as its length and hash (FNV-1a, two seeds).
function textMark(text: string): string {
	let a = 0x811c9dc5;
	let b = 0x9747b28c;
	for (let i = 0; i < text.length; i++) {
		const c = text.charCodeAt(i);
		a = Math.imul(a ^ c, 0x01000193);
		b = Math.imul(b ^ c, 0x5bd1e995);
	}
	return `${text.length}:${a >>> 0}:${b >>> 0}`;
}

// A page derives its steps again with each event; the arguments stay the same object.
const changeMarks = new WeakMap<object, string>();
function changeMark(args: Record<string, unknown>): string {
	const known = changeMarks.get(args);
	if (known) return known;
	const mark = textMark(
		JSON.stringify(args, (k, v) => (LOOKED_FOR.has(k) ? undefined : v)),
	);
	changeMarks.set(args, mark);
	return mark;
}

const brief = (words: string) =>
	words.length > DID_NAME_CHARS
		? `${words.slice(0, DID_NAME_CHARS - 1).trimEnd()}…`
		: words;

/** What one call did; null for a PrismaLens tool, which is said apart. */
export function callWork(call: {
	toolCallId: string;
	name: string;
	args: Record<string, unknown>;
}): CallWork | null {
	const name = call.name.replace(/^`([\s\S]*)`$/, "$1").trim();
	const { args } = call;
	const words =
		typeof args.description === "string" ? args.description.trim() : "";
	// The agent's words may spell out a path; the row then counts instead.
	const said = /[\\/]/.test(words) ? "" : brief(words);
	if (DELEGATE_CALL.test(call.name))
		return {
			id: call.toolCallId,
			did: "agents",
			open: false,
			verb: "read",
			path: null,
			label: said || null,
			same: null,
			named: Object.keys(args).length > 0,
		};
	const mcp = /^mcp__(.+?)__(.+)$/.exec(name);
	if (mcp && (isPlServerName(mcp[1]) || plToolFace(mcp[2] as string)))
		return null;
	const raw = args.command ?? args.cmd;
	const command = Array.isArray(raw) ? raw.join(" ") : raw;
	const runs = typeof command === "string" && command.trim() !== "";
	const line = runs ? (command as string).trim() : "";
	const file = args.path ?? args.file_path ?? args.filePath;
	const path = typeof file === "string" ? file : null;
	const verb = fileVerb(name) === "read" ? "read" : "edited";
	return {
		id: call.toolCallId,
		did: mcp ? "used" : runs ? "ran" : path !== null ? verb : "used",
		open: !mcp && !runs,
		verb,
		path,
		same: line
			? line.length > 200
				? textMark(line)
				: line
			: path !== null && !mcp
				? `${verb}:${path}${verb === "edited" ? `:${changeMark(args)}` : ""}`
				: null,
		label: brief(path?.split(/[\\/]/).at(-1) ?? "") || said || null,
		named: Object.keys(args).length > 0,
	};
}

/** The answers to an approval that keep its call from running. */
const REFUSES: ReadonlySet<PermissionAskOutcome> = new Set([
	"denied",
	"timed_out",
	"stopped",
	"restarted",
	"mode_kept",
	"unattended",
]);

/** The main agent's calls an event opens, the result it carries, and what it says of an approval. */
export function workOf(e: CanonicalEvent): {
	calls: CallWork[];
	end?: CallEnd;
	/** An approval and the call it is about. */
	asks?: { askId: string; callId: string };
	/** An approval that was refused. */
	refused?: string;
	/** An approval a person gave: its receipt names the call. */
	approved?: string;
} {
	if (e.kind === "permission_ask" && e.toolCallId)
		return { calls: [], asks: { askId: e.askId, callId: e.toolCallId } };
	if (e.kind === "permission_answer" && REFUSES.has(e.outcome))
		return { calls: [], refused: e.askId };
	if (e.kind === "permission_answer" && e.outcome === "approved")
		return { calls: [], approved: e.askId };
	if (e.kind === "agent_step" && e.path.length === 0)
		return { calls: e.toolCalls.flatMap((c) => callWork(c) ?? []) };
	if (e.kind === "tool_result")
		return {
			calls: [],
			end: {
				id: e.result.toolCallId,
				ok: e.result.ok,
				category: e.result.toolCategory ?? null,
				seq: e.seq,
			},
		};
	return { calls: [] };
}

/**
 * A turn's calls counted by what they did, or null when it made none. An edit or a read
 * that failed touched no file; a command that failed still ran; a refused call never did.
 */
export function turnDid(
	calls: readonly CallWork[],
	ends: ReadonlyMap<string, CallEnd>,
	refused: ReadonlySet<string> = new Set(),
	/** Calls whose approval stands on its own line: commands it all covers are not counted again. */
	approved: ReadonlySet<string> = new Set(),
): TurnDid | null {
	const byId = new Map<string, CallWork>();
	for (const c of calls)
		if (!refused.has(c.id) && (!byId.has(c.id) || c.named)) byId.set(c.id, c);
	const ran = Array.from(byId.values()).filter((c) => c.did === "ran");
	if (ran.every((c) => approved.has(c.id)))
		for (const c of ran) byId.delete(c.id);
	const files = { edited: new Set<string>(), read: new Set<string>() };
	const did = { edited: 0, agents: 0, ran: 0, read: 0, searched: 0, used: 0 };
	const edits = new Set<string>();
	for (const c of byId.values()) {
		const end = ends.get(c.id);
		const kind =
			c.open && end?.category === "search"
				? "searched"
				: c.open && end?.category === "file"
					? c.verb
					: c.did;
		if (kind === "edited" || kind === "read") {
			if (end?.ok === false) continue;
			files[kind].add(c.path ?? `#${c.id}`);
			if (kind === "edited" && c.label) edits.add(c.label);
		} else did[kind]++;
	}
	const failing = new Map<string, number>();
	let fixed = 0;
	const finished = Array.from(byId.keys())
		.flatMap((id) => ends.get(id) ?? [])
		.sort((a, b) => a.seq - b.seq);
	for (const { id, ok } of finished) {
		const same = byId.get(id)?.same;
		if (!same) continue;
		if (ok) {
			fixed += failing.get(same) ?? 0;
			failing.delete(same);
		} else failing.set(same, (failing.get(same) ?? 0) + 1);
	}
	did.edited = files.edited.size;
	did.read = files.read.size;
	const total = Object.values(did).reduce((a, b) => a + b, 0);
	if (total === 0) return null;
	const only = byId.size === 1 ? Array.from(byId.values())[0]?.label : null;
	const names = edits.size
		? Array.from(edits).slice(0, DID_NAMES)
		: only
			? [only]
			: [];
	return {
		...did,
		...(names.length ? { names } : {}),
		...(fixed ? { fixed } : {}),
	};
}
