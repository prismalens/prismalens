// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import * as clock from "../../../core/clock.js";

/**
 * The scan's file-operation cap, shared with its reader workers through a SharedArrayBuffer.
 * Node's file pool has 4 threads shared by the backend, so a stalled read must never hold more than 2 (#1020, #1239).
 */
export const SCAN_FILE_OPS = 2;

export class OpGate {
	readonly view: Int32Array;

	constructor(
		readonly buffer: SharedArrayBuffer = new SharedArrayBuffer(8),
		readonly max = SCAN_FILE_OPS,
	) {
		this.view = new Int32Array(buffer);
	}

	/** Operations running now, counting any still on the disk after their caller gave up. */
	inUse(): number {
		return Atomics.load(this.view, 0);
	}

	/** The most that ever ran at once. */
	peak(): number {
		return Atomics.load(this.view, 1);
	}

	tryAcquire(): boolean {
		for (;;) {
			const now = Atomics.load(this.view, 0);
			if (now >= this.max) return false;
			if (Atomics.compareExchange(this.view, 0, now, now + 1) === now) {
				for (;;) {
					const peak = Atomics.load(this.view, 1);
					if (peak >= now + 1) break;
					if (Atomics.compareExchange(this.view, 1, peak, now + 1) === peak)
						break;
				}
				return true;
			}
		}
	}

	release(): void {
		Atomics.sub(this.view, 0, 1);
		Atomics.notify(this.view, 0);
	}

	/** Blocks a worker thread until a slot frees. */
	acquireSync(): void {
		while (!this.tryAcquire())
			Atomics.wait(this.view, 0, Atomics.load(this.view, 0), 50);
	}

	/** Waits on the main thread without blocking it; false when `deadline` (epoch ms) passes first. */
	async acquire(deadline: number): Promise<boolean> {
		while (!this.tryAcquire()) {
			const left = deadline - clock.now();
			if (left <= 0) return false;
			const seen = Atomics.load(this.view, 0);
			const wait = waitAsync(this.view, 0, seen, Math.min(left, 50));
			if (wait.async) await wait.value;
		}
		return true;
	}
}

/** ES2024's `Atomics.waitAsync`, which Node 24 has and this package's TypeScript lib predates. */
const waitAsync = (
	Atomics as unknown as {
		waitAsync: (
			view: Int32Array,
			index: number,
			value: number,
			timeout: number,
		) => { async: boolean; value: Promise<unknown> | string };
	}
).waitAsync;

export const TIMED_OUT = Symbol("timed out");

/**
 * Runs `op` in a slot of `gate`, waiting at most `ms` for the slot and the answer together.
 * The slot is held until `op` settles, even after the caller stops waiting, and `track` sees it.
 */
export async function gated<T>(
	gate: OpGate,
	ms: number,
	op: () => Promise<T>,
	track: (settled: Promise<unknown>) => void = () => {},
): Promise<T | typeof TIMED_OUT> {
	const deadline = clock.now() + ms;
	if (!(await gate.acquire(deadline))) return TIMED_OUT;
	let running: Promise<T>;
	try {
		running = op();
	} catch (err) {
		gate.release();
		throw err;
	}
	const settled = running.then(
		() => gate.release(),
		() => gate.release(),
	);
	track(settled);
	let timer: NodeJS.Timeout | undefined;
	try {
		return await Promise.race([
			running,
			new Promise<typeof TIMED_OUT>((resolve) => {
				timer = clock.setTimeout(
					() => resolve(TIMED_OUT),
					Math.max(0, deadline - clock.now()),
				);
			}),
		]);
	} finally {
		clock.clearTimeout(timer);
	}
}
