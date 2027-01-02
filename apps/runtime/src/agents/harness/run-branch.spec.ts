// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { threadBranch } from "./run-worktree.js";

const ID = "1a2b3c4d-0000-4000-8000-000000000000";

describe("a thread's branch name (#1020)", () => {
	it("is the prefix, the title and the start of the thread's id", () => {
		expect(threadBranch(ID, "Fix the login")).toBe("pl/fix-the-login-1a2b3c");
		expect(threadBranch(ID, "Fix the login", "feat")).toBe("feat/fix-the-login-1a2b3c");
	});

	it("is a plain word where the title leaves nothing a branch may hold", () => {
		expect(threadBranch(ID, null)).toBe("pl/thread-1a2b3c");
		expect(threadBranch(ID, " ~^:?*[\\ ")).toBe("pl/thread-1a2b3c");
	});

	it("lets only [a-z0-9-] of a title into the ref, and cuts a long one between words", () => {
		expect(threadBranch(ID, "Org/Shop API..lock")).toBe("pl/org-shop-api-lock-1a2b3c");
		expect(threadBranch(ID, `${"a".repeat(30)} bcd`)).toBe(`pl/${"a".repeat(30)}-1a2b3c`);
	});
});
