// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The shortest interval held: every background loop of the app is at least this long. */
const HELD_MS = 2_000;

export interface HeldLoops {
	/** Runs each loop of this period once, or every loop; answers how many ran. */
	fire(ms?: number): number;
	/** Hands the app the real timers back. */
	restore(): void;
}

/** The app keeps real timers, except that its background loops run only when a test fires them. */
export async function holdLoops(): Promise<HeldLoops> {
	// Late: the scenario workspace is set before any app code loads.
	const { useTimers } = await import("../../../src/host/clock.js");
	const held = new Map<object, { ms: number; run: () => void }>();
	const disarm = (timer?: NodeJS.Timeout | string | number) => {
		if (typeof timer === "object") held.delete(timer);
		clearInterval(timer);
	};
	useTimers({
		setTimeout,
		clearTimeout: disarm,
		clearInterval: disarm,
		setInterval: ((run: () => void, ms = 0) => {
			if (ms < HELD_MS) return setInterval(run, ms);
			// Never due in a test, and unref'd by the app like the one it asked for.
			const timer = setInterval(() => {}, 2 ** 31 - 1);
			held.set(timer, { ms, run });
			return timer;
		}) as typeof setInterval,
	});
	return {
		fire: (ms) => {
			const due = [...held.values()].filter((t) => !ms || t.ms === ms);
			if (!due.length) throw new Error(`No loop runs every ${ms} ms`);
			for (const t of due) t.run();
			return due.length;
		},
		restore: () => useTimers(null),
	};
}

type Pass = (now?: Date, stopping?: AbortSignal) => Promise<unknown>;

/**
 * Leaves a loop's pass to the test, which names the time of each one. The app's own turns do not,
 * or pass the signal of its stop as well, and do nothing.
 */
export function onlyWhenAsked<K extends string>(
	loop: Record<K, Pass>,
	pass: K,
): void {
	const real: Pass = loop[pass];
	const asked: Pass = function (this: unknown, ...args) {
		return args.length === 1 ? real.apply(this, args) : Promise.resolve();
	};
	Object.assign(loop, { [pass]: asked });
}
