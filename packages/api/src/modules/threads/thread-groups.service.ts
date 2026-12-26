// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { randomUUID } from "node:crypto";
import { Injectable } from "@nestjs/common";
import { ORPCError } from "@orpc/nest";
import {
	type AssignThreadsInput,
	type CreateThreadGroupInput,
	type MoveThreadGroupInput,
	type PinOrderInput,
	SETTLE_UNDO_MS,
	type SettledBy,
	type SettleGroupResponse,
	type SettleLeftReason,
	type ThreadGroupInfo,
	type ThreadGroupList,
	type ThreadStatus,
	type UndoResponse,
	type UnsettleGroupResponse,
	type UpdateThreadGroupInput,
} from "@prismalens/contracts";
import { Prisma, type ThreadGroup } from "@prismalens/database";
import * as clock from "../../core/clock.js";
import { stopThreadScripts } from "../../core/harness/thread-scripts.js";
import { PrismaService, writeMany } from "../../core/prisma/prisma.service.js";
import { OUTSTANDING } from "./outstanding.js";
import { isSettled } from "./settled.js";
import {
	type Beside,
	byListOrder,
	type Gap,
	gapOf,
	placesBetween,
} from "./thread-order.js";
import {
	inBatches,
	sectionThreads,
	ThreadStatusService,
} from "./thread-status.service.js";
import { LISTED, ThreadsService } from "./threads.service.js";

/** How long an action can be undone, and how many are kept; both are gone after a restart. */
const UNDO_MS = 10 * 60_000;
const UNDO_KEPT = 100;

type Tx = Prisma.TransactionClient;

/** Everything a move, a sort, a delete or their Undo writes on a thread. */
interface Placement {
	id: string;
	groupId: string | null;
	listPosition: number | null;
	pinPosition: number | null;
	placeActionId: string | null;
}
type PlaceField = "listPosition" | "pinPosition";

/** Rows whose places are compared with each other. */
interface PlacedList {
	key: string;
	model: "Investigation" | "ThreadGroup";
	table: Prisma.Sql;
	place: Prisma.Sql;
	scope: Prisma.Sql;
}

/** What Undo needs of one committed action; `seq` orders it against later renumbers and clearings. */
type Action = { at: number; seq: number } & (
	| {
			kind: "move";
			list: string;
			moved: { before: Placement; first?: number }[];
			/** The other rows a first drag placed, as they were. */
			first: Placement[];
			/** The group this action made. */
			made?: string;
	  }
	| { kind: "sort"; list: string; rows: Placement[] }
	| {
			kind: "ungroup";
			group: ThreadGroup;
			threads: Placement[];
			groups: ThreadGroup[];
	  }
	| { kind: "settle"; ids: string[] }
);

interface Note {
	list: string;
	kind: "renumbered" | "cleared";
	at: number;
	seq: number;
}

interface Write {
	tx: Tx;
	/** This transaction's number: they run one at a time, so a higher one is later. */
	seq: number;
	note(list: string, kind: Note["kind"]): void;
}

/** The list on screen changed before the write; nothing was written. */
class StaleList extends Error {}

const SHOWN_SELECT = {
	id: true,
	status: true,
	createdAt: true,
	updatedAt: true,
	startedAt: true,
	completedAt: true,
	awaitingApprovalAt: true,
	autoPause: true,
	autoResume: true,
	autoSettle: true,
	limitResetsAt: true,
	lastTurnOutcome: true,
	lastVisitedAt: true,
	lastActivityAt: true,
	settledAt: true,
	reopenedAt: true,
	pinnedAt: true,
	archivedAt: true,
	groupId: true,
	listPosition: true,
	pinPosition: true,
} satisfies Prisma.InvestigationSelect;
type ShownRow = Prisma.InvestigationGetPayload<{ select: typeof SHOWN_SELECT }>;

const FINISHED: ReadonlySet<ThreadStatus> = new Set(["done", "stopped"]);
const LEFT: Record<
	Exclude<ThreadStatus, "done" | "stopped">,
	SettleLeftReason
> = {
	approval: "asking",
	question: "asking",
	blocked: "failed",
	failed: "failed",
	interrupted: "failed",
	limited: "failed",
	working: "running",
	waiting: "waiting",
};

const groupIdOf = (list: string) => (list === "none" ? null : list);
const listOf = (groupId: string | null) => groupId ?? "none";
const fieldOf = (list: string): PlaceField =>
	list === "pinned" ? "pinPosition" : "listPosition";
const json = (v: unknown) => JSON.stringify(v);

function threadsIn(list: string): PlacedList {
	return {
		key: list,
		model: "Investigation",
		table: Prisma.sql`"threads"`,
		...(list === "pinned"
			? { place: Prisma.sql`"pinPosition"`, scope: Prisma.sql`1 = 1` }
			: {
					place: Prisma.sql`"listPosition"`,
					scope: Prisma.sql`"groupId" IS ${groupIdOf(list)}`,
				}),
	};
}

function groupsOn(parentGroupId: string | null): PlacedList {
	return {
		key: `level:${parentGroupId ?? ""}`,
		model: "ThreadGroup",
		table: Prisma.sql`"thread_groups"`,
		place: Prisma.sql`"position"`,
		scope: Prisma.sql`"parentGroupId" IS ${parentGroupId}`,
	};
}

/** What makes a shown row a different one for a drop; new activity alone does not. */
const standing = (r: ShownRow, field: PlaceField) =>
	json([r.groupId, r[field], !!r.pinnedAt, !!r.archivedAt, isSettled(r)]);

const notFound = (what: string) =>
	new ORPCError("NOT_FOUND", { message: `${what} not found` });
const refused = (reason: "stale" | "loop" | "not_empty", message: string) =>
	new ORPCError("CONFLICT", { message, data: { reason } });
const stale = () => refused("stale", "The list changed. Try again.");
const loop = () => refused("loop", "A group can't go inside itself.");

const infoOf = (g: ThreadGroup): ThreadGroupInfo => ({
	id: g.id,
	name: g.name,
	color: g.color,
	icon: g.icon,
	parentGroupId: g.parentGroupId,
	position: g.position,
});

const byPosition = (a: ThreadGroup, b: ThreadGroup) =>
	a.position - b.position || (a.id < b.id ? -1 : 1);

/** `id` and every group above it. */
function chainOf(
	groups: ReadonlyMap<string, ThreadGroup>,
	id: string | null,
): Set<string> {
	const chain = new Set<string>();
	let at = id;
	while (at && !chain.has(at)) {
		chain.add(at);
		at = groups.get(at)?.parentGroupId ?? null;
	}
	return chain;
}

/** `id` and every group inside it. */
function insideOf(groups: readonly ThreadGroup[], id: string): Set<string> {
	const inside = new Set([id]);
	// A set's iteration reaches what is added to it on the way.
	for (const at of inside)
		for (const g of groups) if (g.parentGroupId === at) inside.add(g.id);
	return inside;
}

/**
 * Groups of threads and the order a person gives a list. A group has no owner, agent or status.
 * Every write is one short transaction, which the single SQLite connection runs alone.
 */
@Injectable()
export class ThreadGroupsService {
	private readonly actions = new Map<string, Action>();
	private notes: Note[] = [];
	private seq = 0;

	constructor(
		private readonly prisma: PrismaService,
		private readonly threads: ThreadsService,
		private readonly status: ThreadStatusService,
	) {}

	// ---- Reading

	async list(now = clock.date()): Promise<ThreadGroupList> {
		const groups = await this.prisma.threadGroup.findMany();
		const rows = await this.sections(
			{ groupId: { not: null }, archivedAt: null },
			now,
		);
		const none = { threads: 0, asking: 0, failed: 0, settled: 0, pinned: 0 };
		const counts = new Map(groups.map((g) => [g.id, { ...none }]));
		for (const { row, section, state } of rows) {
			const count = counts.get(row.groupId ?? "");
			if (!count) continue;
			if (section === "settled") count.settled++;
			else if (row.pinnedAt) count.pinned++;
			else {
				count.threads++;
				if (section !== "needs") continue;
				if (state?.status === "question" || state?.status === "approval")
					count.asking++;
				else count.failed++;
			}
		}
		return {
			groups: groups
				.sort(byPosition)
				.map((g) => ({ ...infoOf(g), ...(counts.get(g.id) ?? none) })),
		};
	}

	private async sections(
		where: Prisma.InvestigationWhereInput,
		now = clock.date(),
	) {
		const { settleAfterDays } = await this.threads.getSettings();
		const rows = await this.prisma.investigation.findMany({
			where: { AND: [LISTED, where] },
			select: SHOWN_SELECT,
		});
		return sectionThreads(this.prisma, this.status, rows, now, settleAfterDays);
	}

	/** A list as it stands on screen, whatever page or filter a client shows. */
	private async shown(list: string) {
		const field = fieldOf(list);
		const rows = await this.sections({
			archivedAt: null,
			...(list === "pinned"
				? { pinnedAt: { not: null } }
				: { groupId: groupIdOf(list), pinnedAt: null }),
		});
		return rows
			.filter((r) => r.section !== "settled")
			.map((r) => ({ ...r, place: r.row[field] }))
			.sort(byListOrder);
	}

	// ---- Threads: into, out of and within a list

	async assign(input: AssignThreadsInput): Promise<{ undo: string | null }> {
		const { threadIds, groupId } = input;
		if (groupId) await this.requireGroup(this.prisma, groupId);
		if (input.beforeId || input.afterId)
			return { undo: await this.drop(listOf(groupId), threadIds, input) };
		return { undo: await this.unplace(listOf(groupId), threadIds) };
	}

	async pinOrder(input: PinOrderInput): Promise<{ undo: string | null }> {
		const ids = [input.threadId];
		return {
			undo:
				input.beforeId || input.afterId
					? await this.drop("pinned", ids, input)
					: await this.unplace("pinned", ids),
		};
	}

	/** Into the list without a place, which sorts by activity. */
	private async unplace(list: string, ids: string[]): Promise<string | null> {
		const field = fieldOf(list);
		return this.act(async (w) => {
			const groupId = groupIdOf(list);
			if (list !== "pinned" && groupId) await this.requireGroup(w.tx, groupId);
			const rows = (await this.movable(w.tx, list, ids)).filter(
				(r) =>
					r[field] !== null || (list !== "pinned" && r.groupId !== groupId),
			);
			if (!rows.length) return null;
			return {
				action: {
					kind: "move",
					list,
					moved: rows.map((before) => ({ before })),
					first: [],
				},
				write: (by) =>
					this.place(
						w.tx,
						rows.map((r) => ({
							...r,
							...(list === "pinned" ? {} : { groupId }),
							[field]: null,
							placeActionId: by,
						})),
					),
			};
		});
	}

	/** Beside a shown thread. The list is read before the transaction, and once more if it changed under the drop. */
	private async drop(
		list: string,
		ids: string[],
		at: Beside,
	): Promise<string | null> {
		for (let attempt = 0; attempt < 2; attempt++) {
			const shown = await this.shown(list);
			const gap = gapOf(
				shown.map((r) => r.id),
				ids,
				at,
			);
			if (!gap) throw stale();
			if (gap.same) return null;
			try {
				return await this.dropInto(
					list,
					ids,
					gap,
					new Map(shown.map((r) => [r.id, r.row])),
				);
			} catch (e) {
				if (!(e instanceof StaleList)) throw e;
			}
		}
		throw stale();
	}

	private async dropInto(
		list: string,
		ids: string[],
		gap: Gap,
		shown: ReadonlyMap<string, ShownRow>,
	): Promise<string | null> {
		const field = fieldOf(list);
		const placed = (id: string) => shown.get(id)?.[field] != null;
		// Above a thread without a place, every shown one gets a place first, in the order on screen.
		const first = gap.below.every(placed)
			? []
			: [...shown.keys()].filter((id) => !placed(id));
		const firstIds = new Set(first);
		const anchored = (id: string) => placed(id) || firstIds.has(id);
		const above = gap.above.findLast(anchored);
		const below = gap.below.find(anchored);
		const nearest = [gap.above.at(-1), gap.below[0], above, below];
		return this.act(async (w) => {
			const groupId = groupIdOf(list);
			if (list !== "pinned" && groupId) await this.requireGroup(w.tx, groupId);
			await this.requireSame(
				w.tx,
				field,
				shown,
				new Set([...first, ...nearest.filter((id) => id !== undefined)]),
			);
			await this.movable(w.tx, list, ids);
			const plan = await this.fit(w, threadsIn(list), async (l) => {
				const start = first.length
					? placesBetween(null, await this.end(w.tx, l, "MIN"), first.length)
					: [];
				if (!start) return null;
				const starts = new Map(first.map((id, i) => [id, start[i] as number]));
				const now = await this.placements(w.tx, [
					...new Set([
						...ids,
						...first,
						...(above ? [above] : []),
						...(below ? [below] : []),
					]),
				]);
				const places = await this.gapPlaces(w.tx, l, {
					above:
						above === undefined
							? null
							: (starts.get(above) ?? now.get(above)?.[field]),
					below:
						below === undefined
							? null
							: (starts.get(below) ?? now.get(below)?.[field]),
					moved: ids,
					starts,
				});
				return places && { starts, now, places };
			});
			const { starts, now, places } = plan;
			const moving = new Set(ids);
			const others = first.filter((id) => !moving.has(id));
			const before = (id: string) => now.get(id) as Placement;
			return {
				action: {
					kind: "move",
					list,
					moved: ids.map((id) => ({
						before: before(id),
						...(starts.has(id) ? { first: starts.get(id) } : {}),
					})),
					first: others.map(before),
				},
				write: (by) =>
					this.place(w.tx, [
						...others.map((id) => ({
							...before(id),
							[field]: starts.get(id) as number,
							placeActionId: by,
						})),
						...ids.map((id, i) => ({
							...before(id),
							...(list === "pinned" ? {} : { groupId }),
							[field]: places[i] as number,
							placeActionId: by,
						})),
					]),
			};
		});
	}

	/** Places for the moved rows, chosen against every row that holds one, hidden and removed ones included. */
	private async gapPlaces(
		tx: Tx,
		l: PlacedList,
		at: {
			above?: number | null;
			below?: number | null;
			moved: string[];
			starts?: ReadonlyMap<string, number>;
		},
	): Promise<number[] | null> {
		const { above = null, below = null, moved, starts } = at;
		const n = moved.length;
		const moving = new Set(moved);
		const given = [...(starts ?? [])].flatMap(([id, p]) =>
			moving.has(id) ? [] : [p],
		);
		if (above !== null) {
			const next = [
				await this.next(tx, l, above, moved),
				...given.filter((p) => p > above),
			].filter((p) => p !== null);
			return placesBetween(above, next.length ? Math.min(...next) : null, n);
		}
		if (below !== null) {
			const last = [
				await this.previous(tx, l, below, moved),
				...given.filter((p) => p < below),
			].filter((p) => p !== null);
			return placesBetween(last.length ? Math.max(...last) : null, below, n);
		}
		return placesBetween(await this.end(tx, l, "MAX", moved), null, n);
	}

	/** Runs `choose` again after a renumber when the numbers have run out where it needs one. */
	private async fit<T>(
		w: Write,
		l: PlacedList,
		choose: (l: PlacedList) => Promise<T | null>,
	): Promise<T> {
		const fits = await choose(l);
		if (fits) return fits;
		await writeMany(
			w.tx,
			l.model,
			Prisma.sql`UPDATE ${l.table} SET ${l.place} = r.n FROM (
				SELECT "id" AS rid, ROW_NUMBER() OVER (ORDER BY ${l.place}, "id") AS n
				FROM ${l.table} WHERE ${l.scope} AND ${l.place} IS NOT NULL
			) AS r WHERE ${l.table}."id" = r.rid`,
		);
		w.note(l.key, "renumbered");
		const after = await choose(l);
		if (!after) throw stale();
		return after;
	}

	private async next(tx: Tx, l: PlacedList, than: number, but: string[]) {
		return this.held(tx, l, "MIN", Prisma.sql`${l.place} > ${than}`, but);
	}

	private async previous(tx: Tx, l: PlacedList, than: number, but: string[]) {
		return this.held(tx, l, "MAX", Prisma.sql`${l.place} < ${than}`, but);
	}

	private async end(
		tx: Tx,
		l: PlacedList,
		which: "MIN" | "MAX",
		but: string[] = [],
	) {
		return this.held(tx, l, which, Prisma.sql`${l.place} IS NOT NULL`, but);
	}

	private async held(
		tx: Tx,
		l: PlacedList,
		which: "MIN" | "MAX",
		where: Prisma.Sql,
		but: string[],
	): Promise<number | null> {
		const [found] = await tx.$queryRaw<{ place: number | null }[]>(
			Prisma.sql`SELECT ${which === "MIN" ? Prisma.sql`MIN` : Prisma.sql`MAX`}(${l.place}) AS place
				FROM ${l.table} WHERE ${l.scope} AND ${where}
				AND "id" NOT IN (SELECT value FROM json_each(${json(but)}))`,
		);
		return found?.place ?? null;
	}

	/** "Sort by activity": nobody in the list keeps a place, hidden threads included. */
	async unorder(list: string): Promise<{ undo: string | null }> {
		if (list !== "pinned" && list !== "none")
			await this.requireGroup(this.prisma, list);
		return {
			undo: await this.act(async (w) => {
				const rows = await this.holding(w.tx, list);
				if (!rows.length) return null;
				return {
					action: { kind: "sort", list, rows },
					write: async (by) => {
						await this.place(
							w.tx,
							rows.map((r) => ({
								...r,
								[fieldOf(list)]: null,
								placeActionId: by,
							})),
						);
						w.note(list, "cleared");
					},
				};
			}),
		};
	}

	// ---- Undo

	async undo(id: string): Promise<UndoResponse> {
		const action = this.recall(id);
		if (action?.kind === "move") return this.undoMove(id, action);
		if (action?.kind === "sort") return this.undoSort(id, action);
		return { outcome: "ended", skipped: [] };
	}

	private async undoMove(
		id: string,
		action: Extract<Action, { kind: "move" }>,
	): Promise<UndoResponse> {
		const { list, first, moved, made } = action;
		const field = fieldOf(list);
		const result = await this.write(async (w) => {
			const now = await this.placements(w.tx, [
				...moved.map((m) => m.before.id),
				...first.map((r) => r.id),
			]);
			const groups = await this.groups(w.tx);
			const skipped: string[] = [];
			const carries = moved.filter(({ before }) => {
				const ours = now.get(before.id)?.placeActionId === id;
				if (!ours) skipped.push(before.id);
				return ours;
			});
			const back = carries.map((m) => m.before.id);
			const clears = await this.firstDragClears(w.tx, action, id, now, back);

			const returning: {
				before: Placement;
				list: string;
				place: number | null;
			}[] = [];
			for (const { before, first: given } of carries) {
				const home = list === "pinned" ? list : listOf(before.groupId);
				let place = before[field] ?? (clears ? null : (given ?? null));
				const gone =
					list !== "pinned" && before.groupId && !groups.has(before.groupId);
				if (
					gone ||
					(place !== null && this.since(home, "renumbered", action.seq))
				) {
					skipped.push(before.id);
					continue;
				}
				if (this.since(home, "cleared", action.seq)) place = null;
				returning.push({ before, list: home, place });
			}
			returning.sort((a, b) => (a.place ?? 0) - (b.place ?? 0));

			// What is about to leave its place doesn't hold it any more.
			const leaving = [
				...returning.map((r) => r.before.id),
				...(clears ? first.map((r) => r.id) : []),
			];
			const writes: Placement[] = [];
			for (const [i, r] of returning.entries()) {
				let place = r.place;
				if (place !== null) {
					const l = threadsIn(r.list);
					const same = returning.filter(
						(o, j) => j !== i && o.list === r.list && o.place !== null,
					);
					const taken =
						same.some((o, j) => j < i && o.place === place) ||
						(await this.held(
							w.tx,
							l,
							"MIN",
							Prisma.sql`${l.place} = ${place}`,
							leaving,
						)) !== null;
					if (taken) {
						const from = place;
						const next = [
							await this.next(w.tx, l, from, leaving),
							...same.map((o) => o.place),
						].filter((p) => p !== null && p > from) as number[];
						const free = placesBetween(
							from,
							next.length ? Math.min(...next) : null,
							1,
						);
						if (!free) {
							skipped.push(r.before.id);
							continue;
						}
						place = free[0] as number;
						r.place = place;
					}
				}
				writes.push({
					...(now.get(r.before.id) as Placement),
					...(list === "pinned" ? {} : { groupId: r.before.groupId }),
					[field]: place,
					placeActionId: r.before.placeActionId,
				});
			}
			if (clears) {
				for (const r of first)
					writes.push({
						...(now.get(r.id) as Placement),
						[field]: null,
						placeActionId: r.placeActionId,
					});
				w.note(list, "cleared");
			}
			await this.place(w.tx, writes);
			let removed = false;
			if (made && groups.has(made)) {
				removed =
					groups.get(made)?.placeActionId === id &&
					(await this.isEmpty(w.tx, made));
				if (removed) await w.tx.threadGroup.delete({ where: { id: made } });
				else skipped.push(made);
			}
			return { changed: writes.length > 0 || removed, skipped };
		});
		return this.undone(id, result.changed, result.skipped);
	}

	/** All or none of what a first drag placed goes back to sorting by activity, and only when that moves nobody else. */
	private async firstDragClears(
		tx: Tx,
		{ list, first }: Extract<Action, { kind: "move" }>,
		id: string,
		now: ReadonlyMap<string, Placement>,
		back: string[],
	): Promise<boolean> {
		if (!first.length) return false;
		const field = fieldOf(list);
		const places: number[] = [];
		for (const { id: rowId } of first) {
			const row = now.get(rowId);
			const place = row?.[field] ?? null;
			if (!row || row.placeActionId !== id || place === null) return false;
			if (list !== "pinned" && listOf(row.groupId) !== list) return false;
			places.push(place);
		}
		const lowest = places.reduce((a, b) => Math.max(a, b));
		const over = await this.previous(tx, threadsIn(list), lowest, [
			...back,
			...first.map((r) => r.id),
		]);
		return over === null;
	}

	private async undoSort(
		id: string,
		{ list, rows, seq }: Extract<Action, { kind: "sort" }>,
	): Promise<UndoResponse> {
		const field = fieldOf(list);
		const changed = await this.write(async (w) => {
			const now = await this.placements(
				w.tx,
				rows.map((r) => r.id),
			);
			const ours = rows.every((r) => {
				const row = now.get(r.id);
				return (
					row?.placeActionId === id &&
					(list === "pinned" || listOf(row.groupId) === list)
				);
			});
			if (!ours || (await this.end(w.tx, threadsIn(list), "MIN")) !== null)
				return false;
			await this.place(
				w.tx,
				rows.map((r) => ({
					...(now.get(r.id) as Placement),
					[field]: r[field],
					placeActionId: r.placeActionId,
				})),
			);
			return true;
		});
		// The list holds the places it had before the sort, so nothing since then counts.
		if (changed)
			this.notes = this.notes.filter((n) => n.list !== list || n.seq < seq);
		return this.undone(id, changed, []);
	}

	private undone(
		id: string,
		changed: boolean,
		skipped: string[],
	): UndoResponse {
		if (!changed) return { outcome: "changed", skipped };
		this.actions.delete(id);
		return { outcome: "undone", skipped };
	}

	// ---- Groups

	async create(
		input: CreateThreadGroupInput,
	): Promise<{ group: ThreadGroupInfo; undo: string }> {
		const { threadIds = [], parentGroupId = null } = input;
		const id = randomUUID();
		let group!: ThreadGroup;
		const undo = await this.act(async (w) => {
			if (parentGroupId) await this.requireGroup(w.tx, parentGroupId);
			const rows = await this.movable(w.tx, id, threadIds);
			const [position] = await this.firstOn(w, parentGroupId, 1);
			return {
				action: {
					kind: "move",
					list: id,
					moved: rows.map((before) => ({ before })),
					first: [],
					made: id,
				},
				write: async (by) => {
					group = await w.tx.threadGroup.create({
						data: {
							id,
							name: input.name,
							color: input.color ?? null,
							icon: input.icon ?? null,
							parentGroupId,
							position: position as number,
							placeActionId: by,
						},
					});
					await this.place(
						w.tx,
						rows.map((r) => ({
							...r,
							groupId: id,
							listPosition: null,
							placeActionId: by,
						})),
					);
				},
			};
		});
		return { group: infoOf(group), undo: undo as string };
	}

	async update({
		id,
		...data
	}: UpdateThreadGroupInput): Promise<ThreadGroupInfo> {
		return this.write(async ({ tx }) => {
			await this.requireGroup(tx, id);
			return infoOf(await tx.threadGroup.update({ where: { id }, data }));
		});
	}

	async move(input: MoveThreadGroupInput): Promise<ThreadGroupInfo> {
		const { id, parentGroupId } = input;
		return this.write(async (w) => {
			const groups = await this.groups(w.tx);
			const group = groups.get(id);
			if (!group || (parentGroupId && !groups.has(parentGroupId)))
				throw notFound("Group");
			if (chainOf(groups, parentGroupId).has(id)) throw loop();
			const level = [...groups.values()]
				.filter((g) => g.parentGroupId === parentGroupId)
				.sort(byPosition)
				.map((g) => g.id);
			const others = level.filter((g) => g !== id);
			const gap: Gap | null =
				input.beforeId || input.afterId
					? gapOf(level, [id], input)
					: { above: [], below: others, same: level[0] === id };
			if (!gap) throw stale();
			if (gap.same) return infoOf(group);
			const above = gap.above.at(-1);
			const below = gap.below[0];
			const [position] = await this.fit(
				w,
				groupsOn(parentGroupId),
				async (l) => {
					const now = await this.groups(w.tx);
					return this.gapPlaces(w.tx, l, {
						above: above ? now.get(above)?.position : null,
						below: below ? now.get(below)?.position : null,
						moved: [id],
					});
				},
			);
			return infoOf(
				await w.tx.threadGroup.update({
					where: { id },
					data: {
						parentGroupId,
						position: position as number,
						placeActionId: randomUUID(),
					},
				}),
			);
		});
	}

	/** Ungroup: what it holds moves up a level, nested groups first there and threads without a place. */
	async delete(id: string, ifEmpty = false): Promise<{ restore: string }> {
		const restore = await this.act(async (w) => {
			const groups = await this.groups(w.tx);
			const group = groups.get(id);
			if (!group) throw notFound("Group");
			if (ifEmpty && !(await this.isEmpty(w.tx, id)))
				throw refused("not_empty", "This group is not empty.");
			const inner = () =>
				[...groups.values()]
					.filter((g) => g.parentGroupId === id)
					.sort(byPosition);
			const positions = await this.firstOn(
				w,
				group.parentGroupId,
				inner().length,
				[id],
			);
			const nested = inner();
			const threads = await this.rows(w.tx, Prisma.sql`"groupId" = ${id}`);
			return {
				action: { kind: "ungroup", group, threads, groups: nested },
				write: async (by) => {
					await this.placeGroups(
						w.tx,
						nested.map((g, i) => ({
							id: g.id,
							parentGroupId: group.parentGroupId,
							position: positions[i] as number,
							placeActionId: by,
						})),
					);
					await this.place(
						w.tx,
						threads.map((r) => ({
							...r,
							groupId: group.parentGroupId,
							listPosition: null,
							placeActionId: by,
						})),
					);
					await w.tx.threadGroup.delete({ where: { id } });
				},
			};
		});
		return { restore: restore as string };
	}

	async restore(id: string): Promise<UndoResponse> {
		const action = this.recall(id);
		if (action?.kind !== "ungroup") return { outcome: "ended", skipped: [] };
		const { group, seq } = action;
		const skipped = await this.write(async (w) => {
			const groups = await this.groups(w.tx);
			if (groups.has(group.id)) return null;
			const now = await this.placements(
				w.tx,
				action.threads.map((r) => r.id),
			);
			const ours = <T extends { id: string }>(
				rows: T[],
				by: (id: string) => string | null | undefined,
			) => rows.filter((r) => by(r.id) === id);
			const threads = ours(action.threads, (t) => now.get(t)?.placeActionId);
			const nested = ours(action.groups, (g) => groups.get(g)?.placeActionId);
			const parentGroupId =
				group.parentGroupId && groups.has(group.parentGroupId)
					? group.parentGroupId
					: null;
			const chain = chainOf(groups, parentGroupId);
			if (nested.some((g) => chain.has(g.id))) throw loop();
			const level = groupsOn(parentGroupId);
			const moved =
				parentGroupId !== group.parentGroupId ||
				this.since(level.key, "renumbered", seq);
			const taking = nested.map((g) => g.id);
			const position = moved
				? null
				: await this.freeOnLevel(w.tx, level, group.position, taking);
			await w.tx.threadGroup.create({
				data: {
					...group,
					parentGroupId,
					position:
						position ??
						((await this.firstOn(w, parentGroupId, 1, taking))[0] as number),
				},
			});
			await this.placeGroups(
				w.tx,
				nested.map((g) => ({ ...g, parentGroupId: group.id })),
			);
			await this.place(
				w.tx,
				threads.map((r) => ({
					...r,
					pinPosition: now.get(r.id)?.pinPosition ?? null,
				})),
			);
			const back = new Set([...threads.map((r) => r.id), ...taking]);
			return [...action.threads, ...action.groups]
				.map((r) => r.id)
				.filter((r) => !back.has(r));
		});
		if (!skipped) return { outcome: "ended", skipped: [] };
		return this.undone(id, true, skipped);
	}

	/** `place`, or directly after the group that holds it now; null when no number is left there. */
	private async freeOnLevel(
		tx: Tx,
		l: PlacedList,
		place: number,
		but: string[],
	): Promise<number | null> {
		const at = Prisma.sql`${l.place} = ${place}`;
		if ((await this.held(tx, l, "MIN", at, but)) === null) return place;
		const next = await this.next(tx, l, place, but);
		return placesBetween(place, next, 1)?.[0] ?? null;
	}

	private async firstOn(
		w: Write,
		parentGroupId: string | null,
		n: number,
		but: string[] = [],
	): Promise<number[]> {
		if (!n) return [];
		return this.fit(w, groupsOn(parentGroupId), async (l) =>
			placesBetween(null, await this.end(w.tx, l, "MIN", but), n),
		);
	}

	// ---- Settle finished

	/**
	 * Settles the done and stopped threads of a group and the ones inside it. The slow reads pick them;
	 * the transaction checks each again, so one that changed in between is left alone.
	 */
	async settle(id: string): Promise<SettleGroupResponse> {
		const inside = insideOf(await this.prisma.threadGroup.findMany(), id);
		await this.requireGroup(this.prisma, id);
		const rows = await this.sections({
			groupId: { in: [...inside] },
			archivedAt: null,
		});
		const left: SettleGroupResponse["left"] = [];
		const picked: string[] = [];
		for (const { row, section, state } of rows) {
			if (section === "settled") continue;
			const status = state?.status ?? "working";
			if (row.pinnedAt) left.push({ id: row.id, reason: "pinned" });
			else if (status === "done" || status === "stopped") picked.push(row.id);
			// A limit that lifts by itself is a wait; the feed's section already tells the two apart.
			else if (status === "limited" && section !== "needs")
				left.push({ id: row.id, reason: "waiting" });
			else left.push({ id: row.id, reason: LEFT[status] });
		}
		const settleActionId = randomUUID();
		const { ids, undoUntil, seq, late } = await this.write(async (w) => {
			const checked = await this.finished(w.tx, id, picked);
			// Read after the checks, so nothing they saw is later than the settle.
			const settledAt = clock.date();
			const until = new Date(settledAt.getTime() + SETTLE_UNDO_MS);
			if (checked.ids.length)
				await writeMany(
					w.tx,
					"Investigation",
					Prisma.sql`UPDATE "threads" SET "settledAt" = ${settledAt}, "teardownAt" = ${until}, "settleActionId" = ${settleActionId},
						"settledBy" = ${JSON.stringify({ by: "person" } satisfies SettledBy)}, "settleEnds" = NULL
						WHERE "id" IN (SELECT value FROM json_each(${json(checked.ids)}))`,
				);
			return { ...checked, undoUntil: until, seq: w.seq };
		});
		stopThreadScripts(ids);
		left.push(...late);
		if (!ids.length) return { settled: null, ids, undoUntil: null, left };
		this.remember(settleActionId, {
			kind: "settle",
			ids,
			seq,
			at: clock.now(),
		});
		return {
			settled: settleActionId,
			ids,
			undoUntil: undoUntil.toISOString(),
			left,
		};
	}

	/** Of the picked threads, those the group can still settle, read inside the settle's transaction. */
	private async finished(tx: Tx, groupId: string, picked: string[]) {
		const inside = insideOf(await tx.threadGroup.findMany(), groupId);
		const status = this.status.within(tx);
		const ids: string[] = [];
		const late: SettleGroupResponse["left"] = [];
		for (const batch of inBatches(picked)) {
			const rows = await tx.investigation.findMany({
				where: { id: { in: batch } },
				select: SHOWN_SELECT,
			});
			const statuses = await status.statuses(
				rows.map((r) => ({
					...r,
					lastActivityAt: r.lastActivityAt ?? r.updatedAt,
				})),
			);
			const owing = new Set(
				(
					await tx.investigation.findMany({
						where: { id: { in: batch }, OR: OUTSTANDING },
						select: { id: true },
					})
				).map((r) => r.id),
			);
			const now = new Map(rows.map((r) => [r.id, r]));
			for (const id of batch) {
				const r = now.get(id);
				const state = statuses.get(id)?.status;
				if (
					!r ||
					r.archivedAt ||
					!inside.has(r.groupId ?? "") ||
					isSettled(r) ||
					!state ||
					!FINISHED.has(state)
				)
					late.push({ id, reason: "changed" });
				else if (r.pinnedAt) late.push({ id, reason: "pinned" });
				else if (owing.has(id)) late.push({ id, reason: "owes_work" });
				else ids.push(id);
			}
		}
		return { ids, late };
	}

	/** Its Undo: only threads this settle was the last to touch, while their own deadline is ahead. */
	async unsettle(settled: string): Promise<UnsettleGroupResponse> {
		const action = this.recall(settled);
		return this.write(async ({ tx }) => {
			const select = { id: true, settleActionId: true, teardownAt: true };
			const rows: {
				id: string;
				settleActionId: string | null;
				teardownAt: Date | null;
			}[] = [];
			// After a restart the rows still say which settle wrote them.
			if (action?.kind === "settle")
				for (const batch of inBatches(action.ids))
					rows.push(
						...(await tx.investigation.findMany({
							where: { id: { in: batch } },
							select,
						})),
					);
			else
				rows.push(
					...(await tx.investigation.findMany({
						where: { settleActionId: settled },
						select,
					})),
				);
			const now = clock.date();
			const ids: string[] = [];
			const left: UnsettleGroupResponse["left"] = [];
			for (const r of rows)
				if (r.settleActionId !== settled)
					left.push({ id: r.id, reason: "changed" });
				else if (!r.teardownAt || r.teardownAt <= now)
					left.push({ id: r.id, reason: "ended" });
				else ids.push(r.id);
			if (ids.length)
				await writeMany(
					tx,
					"Investigation",
					Prisma.sql`UPDATE "threads" SET "settledAt" = NULL, "teardownAt" = NULL, "settleActionId" = ${randomUUID()}, "settledBy" = NULL, "settleEnds" = NULL
						WHERE "id" IN (SELECT value FROM json_each(${json(ids)}))`,
				);
			return { ids, left };
		});
	}

	// ---- Rows

	private async requireGroup(db: Tx | PrismaService, id: string) {
		const found = await db.threadGroup.findUnique({
			where: { id },
			select: { id: true },
		});
		if (!found) throw notFound("Group");
	}

	/** The threads a person may move into this list; the same ones the feed shows them. */
	private async movable(
		tx: Tx,
		list: string,
		ids: string[],
	): Promise<Placement[]> {
		let found = 0;
		for (const batch of inBatches(ids)) {
			const rows = await tx.investigation.findMany({
				where: { AND: [LISTED, { id: { in: batch } }] },
				select: { pinnedAt: true },
			});
			found += rows.length;
			if (list === "pinned" && rows.some((r) => !r.pinnedAt)) throw stale();
		}
		if (found !== ids.length) throw notFound("Thread");
		const now = await this.placements(tx, ids);
		return ids.map((id) => now.get(id) as Placement);
	}

	private async requireSame(
		tx: Tx,
		field: PlaceField,
		shown: ReadonlyMap<string, ShownRow>,
		ids: ReadonlySet<string>,
	): Promise<void> {
		let same = 0;
		for (const batch of inBatches([...ids])) {
			const rows = await tx.investigation.findMany({
				where: { AND: [LISTED, { id: { in: batch } }] },
				select: SHOWN_SELECT,
			});
			for (const row of rows) {
				const was = shown.get(row.id);
				if (was && standing(was, field) === standing(row, field)) same++;
			}
		}
		if (same !== ids.size) throw new StaleList();
	}

	private async placements(
		tx: Tx,
		ids: string[],
	): Promise<Map<string, Placement>> {
		const rows = await this.rows(
			tx,
			Prisma.sql`"id" IN (SELECT value FROM json_each(${json(ids)}))`,
		);
		return new Map(rows.map((r) => [r.id, r]));
	}

	private holding(tx: Tx, list: string): Promise<Placement[]> {
		const l = threadsIn(list);
		return this.rows(tx, Prisma.sql`${l.scope} AND ${l.place} IS NOT NULL`);
	}

	/** Raw, as Prisma's own lists leave out a removed project's threads. */
	private rows(tx: Tx, where: Prisma.Sql): Promise<Placement[]> {
		return tx.$queryRaw<Placement[]>(
			Prisma.sql`SELECT "id", "groupId", "listPosition", "pinPosition", "placeActionId" FROM "threads" WHERE ${where}`,
		);
	}

	private async groups(tx: Tx): Promise<Map<string, ThreadGroup>> {
		const rows = await tx.threadGroup.findMany();
		return new Map(rows.map((g) => [g.id, g]));
	}

	/** Nothing stored in it, hidden and archived threads included. */
	private async isEmpty(tx: Tx, id: string): Promise<boolean> {
		const [row] = await tx.$queryRaw<{ held: bigint | number }[]>(
			Prisma.sql`SELECT EXISTS (SELECT 1 FROM "threads" WHERE "groupId" = ${id})
				OR EXISTS (SELECT 1 FROM "thread_groups" WHERE "parentGroupId" = ${id}) AS held`,
		);
		return !Number(row?.held);
	}

	/** Writes each row as given. `updatedAt` stays: it orders the feed. */
	private async place(tx: Tx, rows: Placement[]): Promise<void> {
		const [only] = rows;
		if (!only) return;
		if (rows.length === 1) {
			const { id, ...data } = only;
			const { updatedAt } = await tx.investigation.findUniqueOrThrow({
				where: { id },
				select: { updatedAt: true },
			});
			await tx.investigation.update({
				where: { id },
				data: { ...data, updatedAt },
				select: { id: true },
			});
			return;
		}
		await writeMany(
			tx,
			"Investigation",
			Prisma.sql`UPDATE "threads" SET "groupId" = j.value ->> 'groupId', "listPosition" = j.value ->> 'listPosition',
				"pinPosition" = j.value ->> 'pinPosition', "placeActionId" = j.value ->> 'placeActionId'
				FROM json_each(${json(rows)}) AS j WHERE "threads"."id" = j.value ->> 'id'`,
		);
	}

	private async placeGroups(
		tx: Tx,
		rows: Pick<
			ThreadGroup,
			"id" | "parentGroupId" | "position" | "placeActionId"
		>[],
	): Promise<void> {
		if (!rows.length) return;
		await writeMany(
			tx,
			"ThreadGroup",
			Prisma.sql`UPDATE "thread_groups" SET "parentGroupId" = j.value ->> 'parentGroupId',
				"position" = j.value ->> 'position', "placeActionId" = j.value ->> 'placeActionId'
				FROM json_each(${json(rows)}) AS j WHERE "thread_groups"."id" = j.value ->> 'id'`,
		);
	}

	// ---- What Undo remembers

	/** One action a person can undo: planned and written in one transaction, remembered once it commits. */
	private async act(
		plan: (w: Write) => Promise<{
			action: DistributiveOmit<Action, "at" | "seq">;
			write: (by: string) => Promise<void>;
		} | null>,
	): Promise<string | null> {
		const by = randomUUID();
		const done = await this.write(async (w) => {
			const planned = await plan(w);
			await planned?.write(by);
			return planned && { ...planned.action, seq: w.seq, at: clock.now() };
		});
		if (!done) return null;
		this.remember(by, done as Action);
		return by;
	}

	/** A note is taken inside the transaction, so the next one sees it; a rollback takes it back. */
	private async write<T>(run: (w: Write) => Promise<T>): Promise<T> {
		let mine: Note[] = [];
		try {
			return await this.prisma.$transaction(async (tx) => {
				const seq = ++this.seq;
				mine = [];
				return run({
					tx,
					seq,
					note: (list, kind) => {
						const note = { list, kind, seq, at: clock.now() };
						mine.push(note);
						this.notes.push(note);
					},
				});
			});
		} catch (e) {
			this.notes = this.notes.filter((n) => !mine.includes(n));
			throw e;
		}
	}

	private since(list: string, kind: Note["kind"], seq: number): boolean {
		return this.notes.some(
			(n) => n.list === list && n.kind === kind && n.seq > seq,
		);
	}

	private remember(id: string, action: Action): void {
		const old = clock.now() - UNDO_MS;
		// An action older than this is gone, so nothing can ask about a note that is.
		this.notes = this.notes.filter((n) => n.at >= old);
		this.actions.set(id, action);
		for (const [key, a] of this.actions)
			if (a.at < old || this.actions.size > UNDO_KEPT) this.actions.delete(key);
	}

	private recall(id: string): Action | undefined {
		const action = this.actions.get(id);
		return action && action.at >= clock.now() - UNDO_MS ? action : undefined;
	}
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown
	? Omit<T, K>
	: never;
