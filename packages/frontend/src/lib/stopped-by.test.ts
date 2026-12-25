// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { StoppedBy, ThreadRow } from "@prismalens/contracts";
import { describe, expect, it } from "vitest";
import { stoppedWords } from "./stopped-by";
import { rowLine } from "./thread-rows";
import { infoReason, statusReason } from "./thread-status";

const app: StoppedBy = { by: "app", id: "app-1", name: "Claude Code" };
const thread = (title: string | null): StoppedBy => ({
	by: "thread",
	id: "t-2",
	title,
});

describe("who stopped a thread, in words", () => {
	it.each<[string, StoppedBy | undefined, string]>([
		["the user", undefined, "Stopped by you"],
		["an app", app, "Stopped by Claude Code"],
		[
			"a titled thread",
			thread("Fix the flaky test"),
			"Stopped by another thread, Fix the flaky test",
		],
		["an untitled thread", thread(null), "Stopped by another thread"],
		["a blank-titled thread", thread("  "), "Stopped by another thread"],
	])("says it for %s, on the row and in both status reasons", (_, by, words) => {
		const info = { status: "stopped", stoppedBy: by } as const;
		const row = {
			status: "cancelled",
			state: info,
		} as unknown as ThreadRow;
		expect(stoppedWords(by)).toBe(words);
		expect(rowLine(row)).toBe(words);
		expect(statusReason(row, info, 0)).toBe(words);
		expect(infoReason(info, 0)).toBe(words);
	});
});
