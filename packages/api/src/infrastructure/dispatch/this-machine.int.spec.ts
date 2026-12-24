// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { hostname } from "node:os";
import { expect, it } from "vitest";
import { thisMachine } from "./harness-receipt.js";

it("names this machine's start, the same at every read", () => {
	const first = thisMachine();
	// A count on Windows, a uuid elsewhere: never a time, which a clock change would move.
	expect(first).toEqual({
		host: hostname(),
		boot: expect.stringMatching(process.platform === "win32" ? /^[0-9a-f]{1,8}$/i : /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i),
	});
	expect(thisMachine()).toEqual(first);
});
