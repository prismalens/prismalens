// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { PreRunSource } from "@prismalens/contracts";
import { describe, expect, it } from "vitest";
import { coverageCounts, coverageLine } from "./PreRunCoverage";

describe("PreRunCoverage counts and line (case 13)", () => {
	it("computes coverageCounts and coverageLine for few, many, and zero read", () => {
		// Few: found, empty, skipped -> 2 read, 1 skipped
		const few: Pick<PreRunSource, "status">[] = [
			{ status: "found" },
			{ status: "empty" },
			{ status: "skipped" },
		];
		const cFew = coverageCounts(few);
		expect(cFew.read).toBe(2);
		expect(coverageLine(cFew)).toBe("2 read, 1 skipped");

		// Many: 4 found, 1 empty, 1 skipped, 2 not-read -> 5 read, 1 skipped, 2 not read
		const many: Pick<PreRunSource, "status">[] = [
			{ status: "found" },
			{ status: "found" },
			{ status: "found" },
			{ status: "found" },
			{ status: "empty" },
			{ status: "skipped" },
			{ status: "not-read" },
			{ status: "not-read" },
		];
		const cMany = coverageCounts(many);
		expect(cMany.read).toBe(5);
		expect(coverageLine(cMany)).toBe("5 read, 1 skipped, 2 not read");

		// All skipped -> 0 read
		const allSkipped: Pick<PreRunSource, "status">[] = [
			{ status: "skipped" },
			{ status: "skipped" },
		];
		const cSkipped = coverageCounts(allSkipped);
		expect(cSkipped.read).toBe(0);
		expect(coverageLine(cSkipped)).toBe("0 read, 2 skipped");
	});
});
