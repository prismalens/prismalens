// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { atStop, between, every, inOrder, once, Running } from "./lifetime.js";

beforeEach(() => {
	vi.useFakeTimers();
});
afterEach(() => {
	vi.useRealTimers();
});

const gate = () => {
	let open!: () => void;
	const opened = new Promise<void>((r) => {
		open = r;
	});
	return { opened, open };
};

describe("every", () => {
	it("runs once after `first`, then each `ms` from the start, and never after the scope closes", async () => {
		const at: number[] = [];
		const t0 = Date.now();
		const run = new Running(every(100, async () => void at.push(Date.now() - t0), vi.fn(), { first: 30 }));
		await run.start();
		await vi.advanceTimersByTimeAsync(250);
		await run.stop();
		await vi.advanceTimersByTimeAsync(500);
		expect(at).toEqual([30, 100, 200]);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("skips a turn that comes due during a pass", async () => {
		const held = gate();
		const pass = vi.fn(() => held.opened);
		const run = new Running(every(100, pass, vi.fn()));
		await run.start();
		await vi.advanceTimersByTimeAsync(350);
		expect(pass).toHaveBeenCalledTimes(1);
		held.open();
		await vi.advanceTimersByTimeAsync(100);
		expect(pass).toHaveBeenCalledTimes(2);
		await run.stop();
	});

	it("tells a pass under way to stop, then waits for its end", async () => {
		const held = gate();
		const order: string[] = [];
		const run = new Running(
			every(
				100,
				async (stopping) => {
					stopping.addEventListener("abort", () => order.push("told"));
					await held.opened;
					order.push("ended");
				},
				vi.fn(),
			),
		);
		await run.start();
		await vi.advanceTimersByTimeAsync(100);
		const stopped = run.stop().then(() => order.push("stopped"));
		await vi.advanceTimersByTimeAsync(1_000);
		expect(order).toEqual(["told"]);
		held.open();
		await stopped;
		expect(order).toEqual(["told", "ended", "stopped"]);
	});

	it("reports a pass that failed and runs the next", async () => {
		const broken = new Error("broken");
		const pass = vi.fn<() => Promise<void>>().mockRejectedValueOnce(broken).mockResolvedValue(undefined);
		const failed = vi.fn();
		const run = new Running(every(100, pass, failed));
		await run.start();
		await vi.advanceTimersByTimeAsync(200);
		await run.stop();
		expect(failed.mock.calls).toEqual([[broken]]);
		expect(pass).toHaveBeenCalledTimes(2);
	});
});

/** Parts of a service that write down when each starts and ends. */
function recorder() {
	const order: string[] = [];
	const part = (name: string, { start, stop }: { start?: () => unknown; stop?: () => unknown } = {}) =>
		between(
			() => {
				order.push(`${name} starts`);
				return start?.();
			},
			() => {
				order.push(`${name} ends`);
				return stop?.();
			},
		);
	return { order, part };
}
const refuse = (why: string) => () => Promise.reject(new Error(why));

describe("Running", () => {
	it("starts parts one after another and ends them in reverse", async () => {
		const { order, part } = recorder();
		const run = new Running(inOrder(part("a"), part("b")));
		await run.start();
		expect(order).toEqual(["a starts", "b starts"]);
		await run.stop();
		expect(order).toEqual(["a starts", "b starts", "b ends", "a ends"]);
	});

	it("work left for the stop comes after the stop of what follows it", async () => {
		const { order, part } = recorder();
		const run = new Running(inOrder(atStop(() => order.push("rest is written")), part("a")));
		await run.start();
		expect(order).toEqual(["a starts"]);
		await run.stop();
		expect(order).toEqual(["a starts", "a ends", "rest is written"]);
	});

	it("a start that fails ends what had begun, and nothing after it starts", async () => {
		const { order, part } = recorder();
		const run = new Running(inOrder(part("a"), part("b", { start: refuse("no port") }), part("c")));
		await expect(run.start()).rejects.toThrow(new Error("no port"));
		expect(order).toEqual(["a starts", "b starts", "a ends"]);
		await expect(run.stop()).resolves.toBeUndefined();
	});

	it("a start and its stop that both fail are both reported, each to its own caller", async () => {
		const { part } = recorder();
		const run = new Running(inOrder(part("a", { stop: refuse("a broke") }), part("b", { start: refuse("no port") })));
		await expect(run.start()).rejects.toThrow(new Error("no port"));
		await expect(run.stop()).rejects.toThrow(new Error("a broke"));
	});

	it("a stop during a start waits for the step under way, starts nothing more and ends the rest", async () => {
		const { order, part } = recorder();
		const held = gate();
		const run = new Running(
			inOrder(
				part("a"),
				once(async () => {
					await held.opened;
					order.push("written");
				}),
				part("c"),
			),
		);
		const refused = expect(run.start()).rejects.toThrow("Stopped before it had started");
		const stopped = run.stop().then(() => order.push("stopped"));
		await vi.advanceTimersByTimeAsync(1_000);
		expect(order).toEqual(["a starts"]);
		held.open();
		await stopped;
		await refused;
		expect(order).toEqual(["a starts", "written", "a ends", "stopped"]);
	});

	it("a stop asked for by a step of the start starts nothing after that step", async () => {
		const { order, part } = recorder();
		let stopped: Promise<void> | undefined;
		const run: Running = new Running(
			inOrder(
				part("a", {
					start: () => {
						stopped = run.stop();
					},
				}),
				part("b"),
			),
		);
		await expect(run.start()).rejects.toThrow("Stopped before it had started");
		await stopped;
		expect(order).toEqual(["a starts", "a ends"]);
	});

	it("an end that fails keeps none of the others from ending, and every failure is reported", async () => {
		const { order, part } = recorder();
		const run = new Running(
			inOrder(part("a", { stop: refuse("a broke") }), part("b"), part("c", { stop: refuse("c broke") })),
		);
		await run.start();
		const failure = await run.stop().catch((e: unknown) => e);
		expect(order.slice(3)).toEqual(["c ends", "b ends", "a ends"]);
		expect((failure as AggregateError).errors.map((e: Error) => e.message)).toEqual(["c broke", "a broke"]);
	});

	it("a second caller of stop waits for the same end", async () => {
		const { order, part } = recorder();
		const held = gate();
		const run = new Running(part("a", { stop: () => held.opened }));
		await run.start();
		const stops = ["first", "second"].map((who) => run.stop().then(() => order.push(who)));
		await vi.advanceTimersByTimeAsync(1_000);
		expect(order).toEqual(["a starts", "a ends"]);
		held.open();
		await Promise.all(stops);
		expect(order).toEqual(["a starts", "a ends", "first", "second"]);
	});

	it("a stop that comes first refuses the start, and nothing begins", async () => {
		const { order, part } = recorder();
		const run = new Running(part("a"));
		await run.stop();
		await expect(run.start()).rejects.toThrow("Stopped before it had started");
		expect(order).toEqual([]);
	});
});
