// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { reachOf } from "@/lib/marks";

describe("an ask's reach, from its ACP tool kind", () => {
	it.each([
		["read", "read", "Reads files"],
		["search", "read", "Reads files"],
		["edit", "write", "Edits files"],
		["move", "write", "Edits files"],
		["delete", "delete", "Deletes files"],
		["execute", "run", "Runs a command"],
		["fetch", "network", "Reaches the network"],
		["think", "other", "Other action"],
	])("%s reaches %s (%s)", (kind, state, word) => {
		const r = reachOf(kind);
		expect(r).toEqual({ state, word });
	});
});
