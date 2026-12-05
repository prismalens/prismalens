// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { beforeEach, describe, expect, it } from "vitest";
import {
	admit,
	attemptOf,
	isPending,
	type Outcome,
	resetAdmission,
	subscribeAdmission,
} from "./admission";

/** A promise this test releases, so one run can stay in flight. */
function gate() {
	let release: () => void = () => {};
	const promise = new Promise<void>((resolve) => {
		release = resolve;
	});
	return { promise, release };
}

/** Lets the admitted run store `step` and then wait. */
async function settledAttempt(key: string, step: string) {
	let found = attemptOf(key);
	for (let i = 0; i < 20 && !found?.steps.includes(step); i++) {
		await Promise.resolve();
		found = attemptOf(key);
	}
	return found;
}

describe("admit", () => {
	beforeEach(() => {
		resetAdmission();
	});

	it("admits one run per key and returns null without calling run while that key is in flight @behaviour:action#single", async () => {
		const held = gate();
		let calls = 0;
		const first = admit("incident.investigateAgain|inc-1", "single", () => {
			calls += 1;
			return held.promise.then(() => "started");
		});
		const second = admit("incident.investigateAgain|inc-1", "single", () => {
			calls += 1;
			return "again";
		});
		expect(second).toBe(null);
		expect(calls).toBe(1);
		expect(isPending("incident.investigateAgain|inc-1")).toBe(true);
		held.release();
		expect(await first).toEqual({ status: "done", value: "started" });
		expect(calls).toBe(1);
		expect(isPending("incident.investigateAgain|inc-1")).toBe(false);
	});

	it("keeps one run in flight and one queued, and a newer activation supersedes the queued run with its own arguments @behaviour:action#latest", async () => {
		const held = gate();
		const seen: string[] = [];
		const first = admit("makeService.submit|repo-1", "latest", async () => {
			seen.push("in-flight");
			await held.promise;
			return "first";
		});
		const queued = admit("makeService.submit|repo-1", "latest", async () => {
			seen.push("old");
			return "old";
		});
		const newest = admit("makeService.submit|repo-1", "latest", async () => {
			seen.push("newest");
			return "newest";
		});
		expect(await queued).toEqual({ status: "superseded" });
		expect(seen).toEqual(["in-flight"]);
		expect(isPending("makeService.submit|repo-1")).toBe(true);
		held.release();
		expect(await first).toEqual({ status: "done", value: "first" });
		expect(await newest).toEqual({ status: "done", value: "newest" });
		expect(seen).toEqual(["in-flight", "newest"]);
		expect(isPending("makeService.submit|repo-1")).toBe(false);
	});

	it("admits every activation and does not keep a checkpoint when checkpoints were asked for @behaviour:action#every", async () => {
		const held = gate();
		const effects: string[] = [];
		let calls = 0;
		const first = admit(
			"note.save",
			"every",
			async (io) => {
				await io.step("write", () => {
					calls += 1;
					effects.push("first");
					return "draft";
				});
				await held.promise;
				throw new Error("lost");
			},
			{ checkpoints: true },
		);
		const second = admit(
			"note.save",
			"every",
			async (io) => {
				const value = await io.step("write", () => {
					calls += 1;
					effects.push("second");
					return "draft-2";
				});
				await held.promise;
				return value;
			},
			{ checkpoints: true },
		);
		// A serialized `every` would not have run the second effect before the release.
		for (let i = 0; i < 20; i++) await Promise.resolve();
		expect(effects).toEqual(["first", "second"]);
		expect(attemptOf("note.save")).toBe(undefined);
		held.release();
		expect(await first).toEqual({ status: "failed", error: new Error("lost") });
		expect(await second).toEqual({ status: "done", value: "draft-2" });
		expect(calls).toBe(2);
		expect(attemptOf("note.save")).toBe(undefined);
	});

	it("returns null for the same key activated inside run, before its first await, while that run is pending @behaviour:action#single", async () => {
		const held = gate();
		let innerCalls = 0;
		let inner: unknown = "not activated";
		const outer = admit("incident.investigateAgain|inc-1", "single", () => {
			inner = admit("incident.investigateAgain|inc-1", "single", () => {
				innerCalls += 1;
				return "again";
			});
			return held.promise.then(() => "started");
		});
		expect(inner).toBe(null);
		expect(innerCalls).toBe(0);
		held.release();
		expect(await outer).toEqual({ status: "done", value: "started" });
	});

	it("keeps an every key pending from its start until the last concurrent run settles, telling subscribers on each start and settle @behaviour:action#every", async () => {
		const one = gate();
		const two = gate();
		const told: boolean[] = [];
		const stop = subscribeAdmission(() => told.push(isPending("note.save")));
		const first = admit("note.save", "every", () => one.promise);
		expect(isPending("note.save")).toBe(true);
		expect(told).toEqual([true]);
		const second = admit("note.save", "every", () => two.promise);
		expect(told).toEqual([true, true]);
		one.release();
		await first;
		expect(isPending("note.save")).toBe(true);
		expect(told).toEqual([true, true, true]);
		two.release();
		await second;
		expect(isPending("note.save")).toBe(false);
		expect(told).toEqual([true, true, true, false]);
		stop();
	});

	it("admits a different target while the first key is still in flight @behaviour:action#other-target", async () => {
		const held = gate();
		let firstCalls = 0;
		let secondCalls = 0;
		const first = admit("incident.investigateAgain|inc-1", "single", () => {
			firstCalls += 1;
			return held.promise.then(() => "held");
		});
		const second = admit("incident.investigateAgain|inc-2", "single", () => {
			secondCalls += 1;
			return "went";
		});
		expect(await second).toEqual({ status: "done", value: "went" });
		expect(firstCalls).toBe(1);
		expect(secondCalls).toBe(1);
		expect(isPending("incident.investigateAgain|inc-1")).toBe(true);
		expect(isPending("incident.investigateAgain|inc-2")).toBe(false);
		const blocked = admit("incident.investigateAgain|inc-1", "single", () => {
			firstCalls += 1;
			return "no";
		});
		expect(blocked).toBe(null);
		expect(firstCalls).toBe(1);
		held.release();
		expect(await first).toEqual({ status: "done", value: "held" });
	});

	it("keeps the attempt id and a finished step while the run is still pending, and a retry returns that step without calling it again @behaviour:action#checkpoint-resume", async () => {
		const held = gate();
		let creates = 0;
		const running = admit(
			"makeService.submit|repo-1",
			"single",
			async (io) => {
				await io.step("create", () => {
					creates += 1;
					return "svc-1";
				});
				await held.promise;
				throw new Error("link failed");
			},
			{ checkpoints: true },
		);
		const during = await settledAttempt("makeService.submit|repo-1", "create");
		expect(during).toEqual({ id: during?.id, steps: ["create"] });
		expect(creates).toBe(1);
		expect(isPending("makeService.submit|repo-1")).toBe(true);
		held.release();
		expect(await running).toEqual({
			status: "failed",
			error: new Error("link failed"),
		});
		expect(attemptOf("makeService.submit|repo-1")).toEqual(during);
		let resumed: string | undefined;
		const retry: Outcome | null = await admit(
			"makeService.submit|repo-1",
			"single",
			async (io) => {
				resumed = await io.step("create", () => {
					creates += 1;
					return "svc-2";
				});
				throw new Error("link failed");
			},
			{ checkpoints: true },
		);
		expect(retry).toEqual({
			status: "failed",
			error: new Error("link failed"),
		});
		expect(resumed).toBe("svc-1");
		expect(creates).toBe(1);
		expect(attemptOf("makeService.submit|repo-1")).toEqual(during);
	});

	it("drops the attempt when the run succeeds, so nothing is left to resume @behaviour:action#checkpoint-cleared", async () => {
		const done = await admit(
			"makeService.submit|repo-1",
			"single",
			async (io) => {
				const id = await io.step("create", () => "svc-1");
				await io.step("link", () => "linked");
				return id;
			},
			{ checkpoints: true },
		);
		expect(done).toEqual({ status: "done", value: "svc-1" });
		expect(attemptOf("makeService.submit|repo-1")).toBe(undefined);
		expect(isPending("makeService.submit|repo-1")).toBe(false);
	});

	it("gives the next activation a new attempt id and calls every step again after a success @behaviour:action#checkpoint-fresh-attempt", async () => {
		const ids: number[] = [];
		const calls: number[] = [];
		const first = await admit(
			"makeService.submit|repo-1",
			"single",
			async (io) => {
				const current = attemptOf("makeService.submit|repo-1");
				ids.push(current ? current.id : 0);
				await io.step("create", () => {
					calls.push(1);
					return "svc-1";
				});
				return "first";
			},
			{ checkpoints: true },
		);
		expect(first).toEqual({ status: "done", value: "first" });
		expect(attemptOf("makeService.submit|repo-1")).toBe(undefined);
		const second = await admit(
			"makeService.submit|repo-1",
			"single",
			async (io) => {
				const current = attemptOf("makeService.submit|repo-1");
				ids.push(current ? current.id : 0);
				await io.step("create", () => {
					calls.push(2);
					return "svc-2";
				});
				return "second";
			},
			{ checkpoints: true },
		);
		expect(second).toEqual({ status: "done", value: "second" });
		expect(calls).toEqual([1, 2]);
		expect(ids[0] === 0).toBe(false);
		expect(ids[1]).toBe((ids[0] ?? 0) + 1);
		expect(attemptOf("makeService.submit|repo-1")).toBe(undefined);
	});
});
