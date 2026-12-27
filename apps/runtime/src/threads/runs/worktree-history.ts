// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Who last wrote each path of a worktree: the agent's turns, PrismaLens's own rewind, undo and
 * restore writes, or anyone else. An operation records its place among the turns, so its writes
 * are told apart from the user's edits made in the same gap between two turns.
 */
import {
	OP_REF,
	rawDiff,
	type SnapshotStore,
	type StoreRefs,
	sameState,
	type TurnSnapshot,
} from "./worktree-snapshots.js";

/** One write's journal row: the path, and the `mode blob` (or `absent`) it was set to. */
export interface ReceiptRow {
	path: string;
	wrote: string;
}

export const opRef = (op: string, k: string) => `${OP_REF}/${op}/${k}`;

/** Where an operation ran: after which turn, and after how many operations. */
export interface OpPlace {
	afterTurn: number;
	order: number;
}

export function nextPlace(refs: StoreRefs): OpPlace {
	return { afterTurn: refs.turns.at(-1)?.seq ?? -1, order: refs.ops.size };
}

/** An operation that finished its writes, whether it was then committed or dropped. */
export interface FinishedOp extends OpPlace {
	op: string;
	kind: "rewind" | "undo" | "restore";
	backup: string;
	after: string;
	receipt: ReceiptRow[];
}

/** The text of each object, read by one git process. */
async function objectTexts(
	store: SnapshotStore,
	oids: readonly string[],
): Promise<string[]> {
	const out = Buffer.from(
		await store.git(["cat-file", "--batch"], { input: `${oids.join("\n")}\n` }),
	);
	const texts: string[] = [];
	for (let at = 0; texts.length < oids.length; ) {
		const nl = out.indexOf(10, at);
		if (nl < 0) throw new Error("git cat-file ended early");
		const size = Number(out.toString("utf8", at, nl).split(" ")[2]);
		if (!Number.isInteger(size)) throw new Error("A journal object is missing");
		texts.push(out.toString("utf8", nl + 1, nl + 1 + size));
		at = nl + 1 + size + 1;
	}
	return texts;
}

/**
 * The store's finished operations, in the order they ran. A record from before places were kept
 * has none and is left out, unless it is `known` to have run at `afterSeq` (#1697).
 */
export async function finishedOps(
	store: SnapshotStore,
	refs: StoreRefs,
	known?: { op: string; afterSeq: number },
): Promise<FinishedOp[]> {
	const found = [...refs.ops].flatMap(([op, r]) => {
		const [meta, backup, after, receipt] = [
			r.get("meta"),
			r.get("backup"),
			r.get("after"),
			r.get("receipt"),
		];
		return meta && backup && after && receipt
			? [{ op, meta, backup, after, receipt }]
			: [];
	});
	if (!found.length) return [];
	const texts = await objectTexts(
		store,
		found.flatMap((f) => [f.meta, f.receipt]),
	);
	return found
		.flatMap(({ op, backup, after }, i) => {
			const commit = texts[i * 2] as string;
			const place = JSON.parse(
				commit.slice(commit.indexOf("\n\n") + 2),
			) as Partial<OpPlace> & Pick<FinishedOp, "kind">;
			const { afterTurn, order } =
				place.order === undefined && known?.op === op
					? {
							afterTurn:
								refs.turns.findLast((t) => t.seq <= known.afterSeq)?.seq ?? -1,
							// Every operation with a place ran later, and its order is at least 1.
							order: 0,
						}
					: place;
			if (afterTurn === undefined || order === undefined) return [];
			const receipt = JSON.parse(texts[i * 2 + 1] as string) as ReceiptRow[];
			return [
				{ op, kind: place.kind, backup, after, afterTurn, order, receipt },
			];
		})
		.sort((a, b) => a.order - b.order);
}

export interface PathHistory {
	/** Changed by neither a turn nor an operation. */
	outside: Set<string>;
	/** Changed by some turn. */
	byTurn: Set<string>;
	/**
	 * The state a turn or an operation last left at each path, and the turn that content came
	 * from: an operation puts back a turn's earlier content, or content from before them all (null).
	 */
	left: Map<string, { state: string; turn: number | null }>;
	/** `left`'s states with every Restore set aside: a person ran it on its own, so Undo never reverses it. */
	undoable: Map<string, string>;
}

/** Walks `turns` and `ops` in the order they ran, then up to the files `now`. */
export async function historyOf(
	store: SnapshotStore,
	turns: readonly TurnSnapshot[],
	ops: readonly FinishedOp[],
	now: string,
): Promise<PathHistory> {
	const outside = new Set<string>();
	const byTurn = new Set<string>();
	const left: PathHistory["left"] = new Map();
	const undoable: PathHistory["undoable"] = new Map();
	const past = new Map<string, { state: string; turn: number }[]>();
	let at: string | null = null;
	const gapTo = async (to: string) => {
		if (at) for (const d of await rawDiff(store, at, to)) outside.add(d.path);
	};
	const steps = [
		...turns.map((turn) => ({ place: turn.seq, order: -1, turn, op: null })),
		...ops.map((op) => ({
			place: op.afterTurn,
			order: op.order,
			turn: null,
			op,
		})),
	].sort((a, b) => a.place - b.place || a.order - b.order);
	for (const { turn, op } of steps) {
		if (op) {
			await gapTo(op.backup);
			const wrote = new Map(op.receipt.map((r) => [r.path, r.wrote]));
			// A save made while the operation wrote is the user's.
			for (const d of await rawDiff(store, op.backup, op.after))
				if (!sameState(store, d.to, wrote.get(d.path))) outside.add(d.path);
			for (const [path, state] of wrote) {
				if (op.kind !== "restore") undoable.set(path, state);
				left.set(path, {
					state,
					turn:
						past.get(path)?.findLast((x) => sameState(store, x.state, state))
							?.turn ?? null,
				});
			}
			at = op.after;
			continue;
		}
		const first = turn.start ?? turn.end;
		if (first) await gapTo(first);
		if (turn.start && turn.end)
			for (const d of await rawDiff(store, turn.start, turn.end)) {
				byTurn.add(d.path);
				const now = { state: d.to, turn: turn.seq };
				left.set(d.path, now);
				undoable.set(d.path, d.to);
				past.set(d.path, [...(past.get(d.path) ?? []), now]);
			}
		at = turn.end;
	}
	await gapTo(now);
	return { outside, byTurn, left, undoable };
}
