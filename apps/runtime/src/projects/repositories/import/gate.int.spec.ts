// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it, vi } from "vitest";
vi.setConfig({ testTimeout: 5_000 }); // slowest test 110 ms; 3x, rounded up to the second, at least 5 s (#1154)
import { gated, OpGate, SCAN_FILE_OPS, TIMED_OUT } from "./gate.js";

const never = () => new Promise<never>(() => {});
function held() {
	let release!: (v: string) => void;
	const p = new Promise<string>((r) => {
		release = r;
	});
	return { p, release };
}

describe("OpGate and gated (#1239 (b) 2, (a) 10)", () => {
	it("allows 2 file operations at once", () => {
		expect(SCAN_FILE_OPS).toBe(2);
		expect(new OpGate().max).toBe(2);
	});

	it("never runs more than 2 of 6 concurrent operations, and runs them all", async () => {
		const gate = new OpGate();
		let running = 0;
		let most = 0;
		const op = async () => {
			running++;
			most = Math.max(most, running);
			await new Promise((r) => setTimeout(r, 20));
			running--;
			return "done";
		};
		const out = await Promise.all(Array.from({ length: 6 }, () => gated(gate, 2_000, op)));
		expect(out).toEqual(Array(6).fill("done"));
		expect(most).toBe(2);
		expect(gate.peak()).toBe(2);
		expect(gate.inUse()).toBe(0);
	});

	it("answers TIMED_OUT for a stalled operation but holds its slot until it settles, and track sees it", async () => {
		const gate = new OpGate();
		const op = held();
		const tracked: Promise<unknown>[] = [];
		const started = Date.now();
		const out = await gated(gate, 100, () => op.p, (s) => tracked.push(s));
		expect(out).toBe(TIMED_OUT);
		expect(Date.now() - started).toBeLessThan(400);
		expect(gate.inUse()).toBe(1);
		expect(tracked.length).toBe(1);
		op.release("late");
		await tracked[0];
		expect(gate.inUse()).toBe(0);
	});

	it("answers TIMED_OUT without running the op when both slots stay held past its wait", async () => {
		const gate = new OpGate();
		void gated(gate, 50, never);
		void gated(gate, 50, never);
		let ran = false;
		const out = await gated(gate, 100, async () => {
			ran = true;
			return 1;
		});
		expect(out).toBe(TIMED_OUT);
		expect(ran).toBe(false);
		expect(gate.inUse()).toBe(2);
		expect(gate.peak()).toBe(2);
	});
});
