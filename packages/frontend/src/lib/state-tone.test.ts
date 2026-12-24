// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import {
	runStateTone,
	runStatusTone,
} from "./state-tone";

// The look ruling's §1.3 table, row by row: one status, one colour.
describe("state tone map", () => {
	it("runs: live states live, a stop neutral, failed danger, done ok", () => {
		for (const s of ["starting", "working", "stopping"] as const)
			expect(runStateTone(s)).toBe("live");
		expect(runStateTone("stopped")).toBe("neutral");
		expect(runStateTone("failed")).toBe("danger");
		expect(runStateTone("done")).toBe("ok");
	});

	it("persisted runs: running live, completed ok, failed danger, cancelled neutral", () => {
		expect(runStatusTone("running")).toBe("live");
		expect(runStatusTone("completed")).toBe("ok");
		expect(runStatusTone("failed")).toBe("danger");
		expect(runStatusTone("cancelled")).toBe("neutral");
		expect(runStatusTone("pending")).toBe("neutral");
	});
});
