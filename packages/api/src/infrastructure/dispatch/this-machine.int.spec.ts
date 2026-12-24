// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { hostname, uptime } from "node:os";
import { expect, it, vi } from "vitest";
import { thisMachine } from "./harness-receipt.js";

vi.setConfig({ testTimeout: 5_000 }); // reads the system twice; 3x the slowest case, at least 5 s (#1154)

it("names this machine's start, the same at every read", () => {
	const first = thisMachine();
	// A count on Windows, a uuid elsewhere: never a time, which a clock change would move.
	const { upSince, ...start } = first;
	expect(start).toEqual({
		host: hostname(),
		boot: expect.stringMatching(process.platform === "win32" ? /^[0-9a-f]{1,8}$/i : /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i),
	});
	const { upSince: again, ...next } = thisMachine();
	expect(next).toEqual(start);
	const upNow = Date.now() - uptime() * 1_000;
	expect([upSince, again].map((at) => Math.abs(at - upNow) < 1_000)).toEqual([true, true]);
});
