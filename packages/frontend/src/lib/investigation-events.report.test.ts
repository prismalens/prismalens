// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { expect, it } from "vitest";
import { canonicalEventToRow } from "./investigation-events";

it("names a completed branch as a run", () => {
	const row = canonicalEventToRow({ kind: "branch_done", reason: "submitted", timestamp: "2026-01-01T00:00:00Z" } as never);
	expect(row?.message).toBe("Run submitted");
});
