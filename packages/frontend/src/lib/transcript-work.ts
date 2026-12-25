// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * How a turn's work reads as rows: everything between two things the agent said is one
 * segment, drawn as one line, and a live turn folds its earlier segments as it goes.
 */
import {
	type CallEnd,
	plToolFace,
	type TurnDid,
	turnDid,
} from "@prismalens/contracts";
import type { RunStep } from "@/components/run/run-steps";
import { foldClassOf } from "./fold";
import type { ToolTally, TranscriptItem } from "./investigation-events";
import { sayTally } from "./investigation-events";
import { plSummary } from "./pl-tools";
import { workedLabel } from "./spine";

/** Work that joins its neighbours into one line. */
const JOINS = new Set<TranscriptItem["kind"]>([
	"tools",
	"thought",
	"gateway",
	"thinking",
]);

export interface WorkSegment {
	/** Named by what it follows, so its row keeps its place and its fold while it grows. */
	key: string;
	members: number[];
}

/** An allowed call says nothing its step doesn't; any other answer keeps its own line. */
const joins = (it: TranscriptItem, silent: (it: TranscriptItem) => boolean) =>
	JOINS.has(it.kind) ||
	(it.kind === "level" && it.outcome === "allowed") ||
	silent(it);

/** Each run of work between the agent's words; `silent` items draw nothing and never split one. */
export function workSegments(
	items: readonly TranscriptItem[],
	silent: (it: TranscriptItem) => boolean = () => false,
): WorkSegment[] {
	const out: WorkSegment[] = [];
	let run: number[] = [];
	const close = () => {
		const first = run[0];
		if (
			first !== undefined &&
			run.some((i) => !silent(items[i] as TranscriptItem))
		)
			out.push({
				key: `work-${items[first - 1]?.key ?? "start"}`,
				members: run,
			});
		run = [];
	};
	items.forEach((it, i) => {
		if (joins(it, silent)) run.push(i);
		else close();
	});
	close();
	return out;
}

const some = (n: number, one: string, many: string) =>
	`${n} ${n === 1 ? one : many}`;

/** What the steps did, by the counter the server uses for a turn it folds. */
export function didOf(
	steps: readonly Pick<RunStep, "work">[],
	/** The sub-agents started among them, by title; they have rows of their own. */
	agents: readonly string[] = [],
	/** Calls whose approval has its own line beside the row. */
	approved?: ReadonlySet<string>,
): TurnDid | null {
	const ends = new Map<string, CallEnd>();
	for (const { work } of steps) if (work?.end) ends.set(work.end.id, work.end);
	return turnDid(
		[
			...steps.flatMap((s) => s.work?.call ?? []),
			...agents.map((label, i) => ({
				id: `agent-${i}`,
				did: "agents" as const,
				open: false,
				verb: "read" as const,
				path: null,
				label: label || null,
				same: null,
				named: true,
			})),
		],
		ends,
		undefined,
		approved,
	);
}

/** `a.ts and b.ts`, `a.ts, b.ts and 3 more`: the names it has, then how many it leaves out. */
export function listed(names: readonly string[], n: number): string {
	const shown = n > 3 ? names.slice(0, 2) : names;
	return n > shown.length
		? `${shown.join(", ")} and ${n - shown.length} more`
		: `${shown.slice(0, -1).join(", ")}${shown.length > 1 ? " and " : ""}${shown.at(-1)}`;
}

/**
 * `edited app.css and 2 more, ran 4 commands`: what changed something first, at most
 * `kinds` of them. A turn's only call is said in its own words.
 */
export function sayDid(did: TurnDid | null | undefined, kinds = 2): string {
	if (!did) return "";
	const { names = [] } = did;
	const calls = did.edited + did.agents + did.ran + did.used;
	if (names[0] && !did.edited && calls + did.read + did.searched === 1)
		return did.read
			? `read ${names[0]}`
			: did.agents
				? `started sub-agent: ${names[0]}`
				: names[0];
	return [
		did.edited &&
			`edited ${names.length ? listed(names, did.edited) : some(did.edited, "file", "files")}`,
		did.agents && `started ${some(did.agents, "sub-agent", "sub-agents")}`,
		did.ran && `ran ${some(did.ran, "command", "commands")}`,
		did.used && `used ${some(did.used, "tool", "tools")}`,
		did.read && `read ${some(did.read, "file", "files")}`,
		did.searched && `searched ${some(did.searched, "time", "times")}`,
	]
		.filter(Boolean)
		.slice(0, kinds)
		.join(", ");
}

export const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** A turn's closed row, the same live, finished and folded by the server. */
export function turnWords(turn: {
	seconds: number | null;
	did: TurnDid | null | undefined;
	/** The PrismaLens tools it called, by name. */
	pl?: readonly string[];
	/** The row holds the earlier part of a turn still in view. */
	earlier?: boolean;
}): { work: string; pl: string | null } {
	const { did, pl = [] } = turn;
	const acts = pl.filter((n) => plToolFace(n)?.tally);
	const changed = !!did && did.edited + did.agents + did.ran + did.used > 0;
	const own = acts.length ? (changed ? sayDid(did, 1) : "") : sayDid(did);
	const ours = acts.length
		? plSummary(acts)
				.split(", ")
				.slice(0, own ? 1 : 2)
				.join(", ")
		: !own && pl.length
			? plSummary(pl)
			: null;
	const time = turn.earlier ? "Earlier" : workedLabel(turn.seconds);
	return {
		work:
			time && own
				? `${time}${turn.earlier ? ":" : " ·"} ${own}`
				: (time ?? (capital(own) || "Worked")),
		pl: ours,
	};
}

/** What a segment ran, its groups counted together: `Ran 4 commands, read 3 files`. */
export function segmentSummary(
	members: readonly TranscriptItem[],
	opts: { running?: boolean } = {},
): string {
	const total: ToolTally = {
		files: {},
		search: 0,
		source: 0,
		other: 0,
		running: 0,
		refused: 0,
		failedFiles: 0,
	};
	let ended = false;
	for (const m of members) {
		if (m.kind !== "tools" || !m.tally) continue;
		ended ||= !!m.unfinished;
		for (const [verb, n] of Object.entries(m.tally.files) as [
			keyof ToolTally["files"],
			number,
		][])
			total.files[verb] = (total.files[verb] ?? 0) + n;
		total.search += m.tally.search;
		total.source += m.tally.source;
		total.other += m.tally.other;
		total.running += m.tally.running;
		total.refused += m.tally.refused;
		total.failedFiles += m.tally.failedFiles;
	}
	// The live line names what runs now; its count would say it twice.
	if (opts.running) total.running = 0;
	return capital(sayTally(total, ended));
}

/** Things the agent said that a live turn always leaves in view, and how many more pile up before they fold. */
export const LIVE_SAID_KEEP = 2;
export const LIVE_SAID_STEP = 2;

export interface LiveFold {
	at: number;
	hidden: number[];
	start: number;
	/** The first item left in view: a reader away from the tail keeps the fold here. */
	until: string;
}

/**
 * A running turn's earlier work, folded while it runs. It moves in steps, so rows fold
 * now and then and not at every message; `held` stops it where a reader is reading.
 */
export function liveFold(
	items: readonly TranscriptItem[],
	held?: string | null,
	/** The turn's message and the index past its last item; the last turn's when absent. */
	start = items.findLastIndex(
		(it) => it.kind === "operator" && it.state !== "queued",
	),
	end = items.length,
): LiveFold | null {
	const said: number[] = [];
	for (let i = start + 1; i < end; i++) {
		const it = items[i];
		if (it?.kind === "prose" && it.text) said.push(i);
	}
	const over = Math.max(0, said.length - LIVE_SAID_KEEP);
	const folded = over - (over % LIVE_SAID_STEP);
	let until = folded > 0 ? (said[folded] as number) : -1;
	if (held !== undefined) {
		const at = held === null ? -1 : items.findIndex((it) => it.key === held);
		if (at !== -1 || held === null) until = at;
	}
	const hidden: number[] = [];
	for (let i = start + 1; i < until; i++)
		if (foldClassOf(items[i] as TranscriptItem) === "work") hidden.push(i);
	if (!hidden.some((i) => items[i]?.kind !== "prose")) return null;
	return {
		at: hidden[0] as number,
		hidden,
		start,
		until: items[until]?.key ?? "",
	};
}
