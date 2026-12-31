// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { linkChipData } from "./copy-chip";

describe("linkChipData for a page an agent made", () => {
	const page = { type: "artifact", id: "a1", title: "Error budget" } as const;
	const refOf = (chip: ReturnType<typeof linkChipData>) =>
		JSON.parse(chip?.["data-chip"] ?? "null").ref;

	it("names the page by its key, since a1 repeats across runs", () => {
		expect(refOf(linkChipData({ ...page, key: "run:9" }, "t1"))).toEqual({
			kind: "artifact",
			id: "t1/run:9",
			label: "Error budget",
		});
	});

	it("falls back to its id when the answer has no key", () => {
		expect(refOf(linkChipData(page, "t1")).id).toBe("t1/a1");
	});
});
