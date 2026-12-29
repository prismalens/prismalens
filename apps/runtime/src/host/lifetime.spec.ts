// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { between, every, inOrder, once, ServiceScope } from "./lifetime.js";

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
		const scope = new ServiceScope();
		await scope.start(every(100, async () => void at.push(Date.now() - t0), vi.fn(), { first: 30 }));
		await vi.advanceTimersByTimeAsync(250);
		await scope.stop();
		await vi.advanceTimersByTimeAsync(500);
		expect(at).toEqual([30, 100, 200]);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("skips a turn that comes due during a pass", async () => {
		const held = gate();
		const pass = vi.fn(() => held.opened);
		const scope = new ServiceScope();
		await scope.start(every(100, pass, vi.fn()));
		await vi.advanceTimersByTimeAsync(350);
		expect(pass).toHaveBeenCalledTimes(1);
		held.open();
		await vi.advanceTimersByTimeAsync(100);
		expect(pass).toHaveBeenCalledTimes(2);
		await scope.stop();
	});

	it("tells a pass under way to stop, then waits for its end", async () => {
		const held = gate();
		const order: string[] = [];
		const scope = new ServiceScope();
		await scope.start(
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
		await vi.advanceTimersByTimeAsync(100);
		const stopped = scope.stop().then(() => order.push("stopped"));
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
		const scope = new ServiceScope();
		await scope.start(every(100, pass, failed));
		await vi.advanceTimersByTimeAsync(200);
		await scope.stop();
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

describe("ServiceScope", () => {
	it("starts parts one after another and ends them in reverse, each time it is started", async () => {
		const { order, part } = recorder();
		const scope = new ServiceScope();
		const life = inOrder(part("a"), part("b"));
		const once = ["a starts", "b starts", "b ends", "a ends"];
		await scope.start(life);
		await scope.stop();
		expect(order).toEqual(once);
		await scope.start(life);
		await scope.stop();
		expect(order).toEqual([...once, ...once]);
	});

	it("a second start ends the first before it begins", async () => {
		const { order, part } = recorder();
		const scope = new ServiceScope();
		await scope.start(part("a"));
		await scope.start(part("b"));
		expect(order).toEqual(["a starts", "a ends", "b starts"]);
		await scope.stop();
	});

	it("a start that fails ends what had begun, and nothing after it starts", async () => {
		const { order, part } = recorder();
		const scope = new ServiceScope();
		await expect(
			scope.start(inOrder(part("a"), part("b", { start: refuse("no port") }), part("c"))),
		).rejects.toThrow("no port");
		expect(order).toEqual(["a starts", "b starts", "a ends"]);
		await expect(scope.stop()).resolves.toBeUndefined();
	});

	it("a stop during a start waits for the step under way, starts nothing more and ends the rest", async () => {
		const { order, part } = recorder();
		const held = gate();
		const scope = new ServiceScope();
		const starting = scope.start(
			inOrder(
				part("a"),
				once(async () => {
					await held.opened;
					order.push("written");
				}),
				part("c"),
			),
		);
		const refused = expect(starting).rejects.toThrow("Stopped before it had started");
		const stopped = scope.stop().then(() => order.push("stopped"));
		await vi.advanceTimersByTimeAsync(1_000);
		expect(order).toEqual(["a starts"]);
		held.open();
		await stopped;
		await refused;
		expect(order).toEqual(["a starts", "written", "a ends", "stopped"]);
	});

	it("a stop asked for by a step of the start starts nothing after that step", async () => {
		const { order, part } = recorder();
		const scope = new ServiceScope();
		let stopped: Promise<void> | undefined;
		const starting = scope.start(
			inOrder(
				part("a", {
					start: () => {
						stopped = scope.stop();
					},
				}),
				part("b"),
			),
		);
		await expect(starting).rejects.toThrow("Stopped before it had started");
		await stopped;
		expect(order).toEqual(["a starts", "a ends"]);
	});

	it("an end that fails keeps none of the others from ending, and every failure is reported", async () => {
		const { order, part } = recorder();
		const scope = new ServiceScope();
		await scope.start(
			inOrder(part("a", { stop: refuse("a broke") }), part("b"), part("c", { stop: refuse("c broke") })),
		);
		const failure = await scope.stop().catch((e: unknown) => e);
		expect(order.slice(3)).toEqual(["c ends", "b ends", "a ends"]);
		expect((failure as AggregateError).errors.map((e: Error) => e.message)).toEqual(["c broke", "a broke"]);
	});

	it("a second caller of stop waits for the same end", async () => {
		const { order, part } = recorder();
		const held = gate();
		const scope = new ServiceScope();
		await scope.start(part("a", { stop: () => held.opened }));
		const stops = ["first", "second"].map((who) => scope.stop().then(() => order.push(who)));
		await vi.advanceTimersByTimeAsync(1_000);
		expect(order).toEqual(["a starts", "a ends"]);
		held.open();
		await Promise.all(stops);
		expect(order).toEqual(["a starts", "a ends", "first", "second"]);
	});

	it("a stop without a start does nothing", async () => {
		await expect(new ServiceScope().stop()).resolves.toBeUndefined();
	});
});
