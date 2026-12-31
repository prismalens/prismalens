// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it, vi } from "vitest";
import { oneAtATime, oneAtATimePerKey } from "./turns.js";

/** Work a test ends by hand, that notes when it starts. */
function held(name: string, log: string[]) {
	let end!: () => void;
	const ended = new Promise<string>((resolve) => {
		end = () => resolve(name);
	});
	return {
		work: () => {
			log.push(name);
			return ended;
		},
		end,
	};
}

/** Lets everything that can go on now do so; the clock stands still. */
const settle = () => vi.advanceTimersByTimeAsync(0);

describe("work that runs one at a time", () => {
	it("starts in the order asked for, each once the one before it has ended, and answers its own caller", async () => {
		const turns = oneAtATime();
		const log: string[] = [];
		const [a, b, c] = ["a", "b", "c"].map((name) => held(name, log)) as [
			ReturnType<typeof held>,
			ReturnType<typeof held>,
			ReturnType<typeof held>,
		];
		const answers = [turns(a.work), turns(b.work), turns(c.work)];
		await settle();
		const atFirst = [...log];
		a.end();
		await settle();
		const afterOne = [...log];
		b.end();
		c.end();

		expect(await Promise.all(answers)).toEqual(["a", "b", "c"]);
		expect({ atFirst, afterOne, log }).toEqual({
			atFirst: ["a"],
			afterOne: ["a", "b"],
			log: ["a", "b", "c"],
		});
	});

	it("work that fails, or throws before its first wait, rejects its caller with that error and lets the next run", async () => {
		const turns = oneAtATime();
		const failure = new Error("failed");
		const thrown = new Error("thrown");
		const results = await Promise.allSettled([
			turns(() => Promise.reject(failure)),
			turns(() => {
				throw thrown;
			}),
			turns(() => "ran"),
		]);

		expect(results).toEqual([
			{ status: "rejected", reason: failure },
			{ status: "rejected", reason: thrown },
			{ status: "fulfilled", value: "ran" },
		]);
	});

	it("never starts in its caller's own stack", async () => {
		const turns = oneAtATime();
		const log: string[] = [];
		const ran = turns(() => {
			log.push("work");
		});
		log.push("caller");
		await ran;

		expect(log).toEqual(["caller", "work"]);
	});

	it("idle resolves only once everything asked for before it has ended, the work still waiting its turn too", async () => {
		const turns = oneAtATime();
		const log: string[] = [];
		const a = held("a", log);
		const b = held("b", log);
		void turns(a.work);
		void turns(b.work);
		const idle = turns.idle().then(() => log.push("idle"));
		await settle();
		const whileFirst = [...log];
		a.end();
		await settle();
		const whileSecond = [...log];
		b.end();
		await idle;

		expect({ whileFirst, whileSecond, log }).toEqual({
			whileFirst: ["a"],
			whileSecond: ["a", "b"],
			log: ["a", "b", "idle"],
		});
	});

	it("hands the turn on without a timer, so none has to pass", async () => {
		const turns = oneAtATime();

		// The clock and `setImmediate` are held in a small test, and nothing here moves them.
		expect(
			await Promise.all([turns(async () => 1), turns(async () => 2)]),
		).toEqual([1, 2]);
	});
});

describe("work that runs one at a time per key", () => {
	it("holds back work with the same key and no other, also once a key has been idle", async () => {
		const turns = oneAtATimePerKey();
		await turns("x", () => "earlier");
		const log: string[] = [];
		const first = held("x1", log);
		const asked = [
			turns("x", first.work),
			turns("x", () => log.push("x2")),
			turns("y", () => log.push("y1")),
		];
		await settle();
		const whileHeld = [...log];
		first.end();
		await Promise.all(asked);

		expect({ whileHeld, log }).toEqual({
			whileHeld: ["x1", "y1"],
			log: ["x1", "y1", "x2"],
		});
	});
});
