// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The contracts' `LIVE_CURSOR_HEADER`, kept here so the shell chunk loads no schema code. */
export const LIVE_CURSOR_HEADER = "x-pl-live-cursor";

const parse = (cursor: string) => {
	const [epoch = "", seq] = cursor.split(".");
	return { epoch, seq: Number(seq) };
};

export type ReadCursor = ReturnType<typeof createReadCursor>;

/** One host's place between its reads and its change stream; two hosts' epochs never compare. */
export function createReadCursor() {
	/** The earliest change-stream cursor this page's reads began at. */
	let earliest: { epoch: string; seq: number; raw: string } | null = null;
	/** The first stream message this page applied, and the re-read a read from before it needs. */
	let joined: { epoch: string; seq: number; beat: boolean } | null = null;
	/** The newest stream message this page has applied: the frames after the join are in it too. */
	let latest: { epoch: string; seq: number } | null = null;
	let onLate: (() => void) | null = null;

	function noteJoined(cursor: string, beat: boolean, late: () => void): void {
		if (joined) return;
		joined = { ...parse(cursor), beat };
		onLate = late;
	}

	/** Every stream message the page applies, a frame after the join included. */
	function noteApplied(cursor: string): void {
		const { epoch, seq } = parse(cursor);
		if (!Number.isFinite(seq)) return;
		if (!latest || latest.epoch !== epoch || seq > latest.seq)
			latest = { epoch, seq };
	}

	/**
	 * A response from this cursor began before the page joined, and missed the frames between. An
	 * early answer a query takes after the join also missed every frame applied before the query
	 * existed, so only a cursor at or past the newest applied message is current.
	 */
	function beforeJoin(raw: string | null, early = false): boolean {
		if (!raw || !joined) return false;
		const { epoch, seq } = parse(raw);
		if (!Number.isFinite(seq)) return false;
		if (early) {
			const newest = latest ?? joined;
			return epoch !== newest.epoch || newest.seq > seq;
		}
		return epoch !== joined.epoch || joined.seq > seq + (joined.beat ? 0 : 1);
	}

	function noteReadCursor(raw: string | null): void {
		if (!raw) return;
		const { epoch, seq } = parse(raw);
		if (!Number.isFinite(seq)) return;
		if (onLate && beforeJoin(raw)) onLate();
		// Another epoch than the first read's is a restart since: keep the older one, so it resets.
		if (!earliest || (earliest.epoch === epoch && seq < earliest.seq))
			earliest = { epoch, seq, raw };
	}

	/** Frames came after this page's reads: a beat past it, or a frame past the one right after it. */
	function missedSince(cursor: string, beat: boolean): boolean {
		if (!earliest) return false;
		const { epoch, seq } = parse(cursor);
		if (epoch !== earliest.epoch) return true;
		return seq > earliest.seq + (beat ? 0 : 1);
	}

	return {
		noteJoined,
		noteApplied,
		beforeJoin,
		noteReadCursor,
		missedSince,
		readCursor: (): string | undefined => earliest?.raw,
		/** Tests start from a page with no reads. */
		forget(): void {
			earliest = null;
			joined = null;
			latest = null;
			onLate = null;
		},
	};
}
