// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { LIVE_WORKFLOW_STATUSES } from "@prismalens/contracts";
import type { Prisma } from "@prismalens/database";
import * as clock from "../../core/clock.js";

export const FOLDER_BUSY = "A thread is already working in this folder.";

type Db = Pick<
	Prisma.TransactionClient,
	"repository" | "investigation" | "checkoutLease"
>;

const fold = (p: string) =>
	process.platform === "win32" || process.platform === "darwin"
		? p.toLowerCase()
		: p;

/** A realpath that gives up, as unknown, past `ms`: a stalled drive never holds a request. */
const CANONICAL_MS = 3000;

/** Realpaths still running, answered or not; past the cap none starts, so a stalled drive holds few threads. */
let pending = 0;
export const CANONICAL_MAX = 8;
export const pendingCanonical = () => pending;
/** How long a read waits for a free place: listings on a healthy disk free one in milliseconds. */
export const CANONICAL_WAIT_MS = 1000;
/** Reads waiting for a place, in the order they came. */
const waiting: Array<() => void> = [];
/** Live runs a lock check reads one at a time; more than this answers busy. */
const FANOUT_MAX = 16;

/**
 * Transaction budget for the folder checks (#1020): live runs are read one at a time,
 * each lookup capped at its wait plus CANONICAL_MS, plus Prisma's 5 s default for the queries.
 */
export const FOLDER_TX = {
	timeout: (FANOUT_MAX + 1) * (CANONICAL_WAIT_MS + CANONICAL_MS) + 5000,
};

/** Too many folder reads are still waiting on the disk. */
export class CanonicalBusy extends Error {
	constructor() {
		super("Folder reads busy. Try again in a moment.");
	}
}

/** Waits to be handed a place; throws CanonicalBusy when none frees in CANONICAL_WAIT_MS. */
function placeFrees(): Promise<void> {
	return new Promise<void>((resolve, reject) => {
		const turn = () => {
			clock.clearTimeout(timer);
			resolve();
		};
		const timer = clock.setTimeout(() => {
			waiting.splice(waiting.indexOf(turn), 1);
			reject(new CanonicalBusy());
		}, CANONICAL_WAIT_MS);
		waiting.push(turn);
	});
}

/** Hands the place to the longest waiting read, or frees it. */
function leavePlace(): void {
	const next = waiting.shift();
	if (next) next();
	else pending--;
}

/**
 * The folder as the disk names it (links, junctions and short names resolved); null if unknown.
 * Throws CanonicalBusy when CANONICAL_MAX reads stay pending past the wait (#1020).
 */
export async function canonical(
	p: string,
	ms = CANONICAL_MS,
): Promise<string | null> {
	if (pending < CANONICAL_MAX) pending++;
	else await placeFrees();
	let timer: NodeJS.Timeout | undefined;
	const op = realpath(p);
	op.catch(() => {}).finally(leavePlace);
	try {
		return await Promise.race([
			op,
			new Promise<null>((r) => {
				timer = clock.setTimeout(() => r(null), ms);
			}),
		]);
	} catch {
		return null;
	} finally {
		clock.clearTimeout(timer);
	}
}

const drive = (p: string) => p.replace(/^[a-z]:/, (d) => d.toUpperCase());

/**
 * The written path is the disk's own name for it, exactly: letter case counts, since a
 * case-sensitive folder may hold `Alias` linking to `alias`; only a drive letter is folded.
 */
export function sameAsDisk(written: string, real: string): boolean {
	return drive(written) === drive(real);
}

/**
 * True when no part of `p` is a link, junction or short name: the disk names it as written
 * (#1020). Never blocks the event loop; a swap after this check is not caught.
 */
export async function isCanonical(p: string, ms?: number): Promise<boolean> {
	try {
		const real = await canonical(p, ms);
		return real !== null && sameAsDisk(resolve(p), real);
	} catch (e) {
		if (e instanceof CanonicalBusy) return false;
		throw e;
	}
}

/** One folder holds the other, or they are the same; both already as the disk names them. */
export function overlaps(a: string, b: string): boolean {
	const within = (root: string, p: string) => {
		const rel = relative(fold(root), fold(p));
		const up = rel === ".." || rel.startsWith(`..${sep}`);
		return rel === "" || (!up && !isAbsolute(rel));
	};
	return within(a, b) || within(b, a);
}

/** `p` as the disk names it, or as written when that is unknown. */
const named = async (p: string) => (await canonical(p)) ?? p;

/** Folders Start git here is turning into repos, one entry per hold; this server admits every run. */
const converting = new Map<symbol, string>();

/** Holds off runs in `folder` and folders nested with it until the returned release, which frees only this hold. */
export function holdConversion(folder: string): () => void {
	const own = Symbol("hold");
	converting.set(own, folder);
	return () => {
		converting.delete(own);
	};
}

/**
 * A plain folder runs in place, so at most one live run may work in it or in a folder
 * nested with it, and none while it is turning into a repo (#1020). Run inside the
 * transaction that admits the run.
 */
export async function folderBusy(
	db: Db,
	repositoryId: string,
	selfId?: string,
): Promise<boolean> {
	const repo = await db.repository.findUnique({
		where: { id: repositoryId },
		select: { plain: true, url: true },
	});
	if (!repo?.plain) return false;
	// A thread that opens the folder's repositories works in those, never in the folder itself.
	const opens =
		selfId &&
		(await db.investigation.findFirst({
			where: { id: selfId, roots: { some: {} } },
			select: { id: true },
		}));
	if (opens) return false;
	return busyAt(db, repo.url, selfId);
}

/**
 * Another live run works in `folder` or a folder nested with it: a plain folder's run, a
 * borrowed checkout's lease (#1024), or a folder turning into a repo.
 */
export async function busyAt(
	db: Pick<Db, "investigation" | "checkoutLease">,
	folder: string,
	selfId?: string,
): Promise<boolean> {
	try {
		const at = await named(folder);
		for (const c of converting.values())
			if (overlaps(await named(c), at)) return true;
	} catch (e) {
		// Unknown is busy: a run never starts beside one it could not rule out.
		if (e instanceof CanonicalBusy) return true;
		throw e;
	}
	return (
		(await liveIn(db, folder, selfId)) || (await leaseNear(db, folder, selfId))
	);
}

/**
 * A checkout lease (#1024) nested with `folder`, or on it, other than `selfId`'s. A lease holds
 * until its run's agent has exited, whatever the run's status: an agent a restart left may still run.
 */
export async function leaseNear(
	db: Pick<Db, "checkoutLease">,
	folder: string,
	selfId?: string,
): Promise<boolean> {
	const held = await db.checkoutLease.findMany({
		where: selfId ? { investigationId: { not: selfId } } : {},
		select: { canonicalPath: true },
	});
	if (!held.length) return false;
	try {
		// Lease paths are stored as the disk names them.
		const at = await named(folder);
		return held.some((l) => overlaps(l.canonicalPath, at));
	} catch (e) {
		if (e instanceof CanonicalBusy) return true;
		throw e;
	}
}

/** A live run of any plain folder nested with `folder`, or the same one, other than `selfId`. */
export async function liveIn(
	db: { investigation: Pick<Db["investigation"], "findMany"> },
	folder: string,
	selfId?: string,
): Promise<boolean> {
	const live = await db.investigation.findMany({
		where: {
			...(selfId ? { id: { not: selfId } } : {}),
			status: { in: [...LIVE_WORKFLOW_STATUSES] },
			repository: { plain: true },
			roots: { none: {} },
		},
		select: { repository: { select: { url: true } } },
	});
	const urls = live.flatMap((r) => (r.repository ? [r.repository.url] : []));
	if (urls.length > FANOUT_MAX) return true;
	try {
		const at = await named(folder);
		// One at a time, so a check holds at most one pending read.
		for (const u of urls) if (overlaps(await named(u), at)) return true;
		return false;
	} catch (e) {
		if (e instanceof CanonicalBusy) return true;
		throw e;
	}
}
