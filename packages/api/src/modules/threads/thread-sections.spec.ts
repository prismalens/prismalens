// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import {
	isUnseen,
	type SectionFacts,
	threadSection,
	unitsOf,
} from "./thread-sections.js";

const NOW = new Date("2026-11-10T12:00:00Z");
const at = (iso: string) => new Date(`2026-11-${iso}Z`);

const facts = (over: Partial<SectionFacts> = {}): SectionFacts => ({
	status: "completed",
	awaitingApprovalAt: null,
	lastTurnOutcome: "answered",
	lastVisitedAt: at("10T11:00:00"),
	settledAt: null,
	lastActivityAt: at("10T10:00:00"),
	...over,
});

describe("threadSection (#1020)", () => {
	it("puts a waiting ask in Needs you, even on a settled thread", () => {
		const t = facts({
			status: "running",
			awaitingApprovalAt: at("10T11:30:00"),
			settledAt: at("10T11:59:00"),
		});
		expect(threadSection(t, NOW, 3)).toBe("needs");
	});

	it("puts an unseen answer or failure in Needs you, over a settle", () => {
		const answer = facts({
			lastVisitedAt: at("10T09:00:00"),
			settledAt: at("10T09:30:00"),
		});
		expect(threadSection(answer, NOW, 3)).toBe("needs");
		const failed = facts({ status: "failed", lastVisitedAt: null });
		expect(threadSection(failed, NOW, 3)).toBe("needs");
	});

	it("keeps a stopped or cancelled thread out of Needs you", () => {
		expect(isUnseen(facts({ status: "cancelled", lastVisitedAt: null }))).toBe(
			false,
		);
		expect(
			isUnseen(facts({ lastTurnOutcome: "stopped", lastVisitedAt: null })),
		).toBe(false);
	});

	it("lists a live thread as Working", () => {
		expect(threadSection(facts({ status: "running" }), NOW, 3)).toBe("working");
	});

	it("settles on Settle, and returns to Active on new activity", () => {
		const settled = facts({ settledAt: at("10T11:00:00") });
		expect(threadSection(settled, NOW, 3)).toBe("settled");
		const woke = facts({
			settledAt: at("10T11:00:00"),
			lastActivityAt: at("10T11:30:00"),
			lastVisitedAt: at("10T11:45:00"),
		});
		expect(threadSection(woke, NOW, 3)).toBe("active");
	});

	it("puts an unseen thread back where it was after Settle and Undo, recent or old", () => {
		for (const lastActivityAt of [at("10T11:30:00"), at("01T10:00:00")]) {
			const before = facts({ lastVisitedAt: null, lastActivityAt });
			expect(threadSection(before, NOW, 3)).toBe("needs");
			const settled = { ...before, settledAt: at("10T11:59:00") };
			expect(isUnseen(settled)).toBe(false);
			expect(threadSection(settled, NOW, 3)).toBe("settled");
			const undone = { ...settled, settledAt: null };
			expect(threadSection(undone, NOW, 3)).toBe("needs");
		}
	});

	it("settles a thread after the quiet days", () => {
		const quiet = facts({ lastActivityAt: at("07T12:00:00") });
		expect(threadSection(quiet, NOW, 3)).toBe("settled");
		expect(threadSection(quiet, NOW, 4)).toBe("active");
	});

	it("tracks seen per thread", () => {
		const opened = facts({ lastVisitedAt: at("10T11:00:00") });
		const sibling = facts({ lastVisitedAt: null });
		expect(isUnseen(opened)).toBe(false);
		expect(isUnseen(sibling)).toBe(true);
	});

	it("threadSection with status: 'approval' -> needs", () => {
		const t = facts({ status: "running" });
		expect(threadSection(t, NOW, 3, "approval")).toBe("needs");
	});

	it("threadSection with status: 'failed' unseen -> needs", () => {
		const t = facts({ status: "failed", lastVisitedAt: null });
		expect(threadSection(t, NOW, 3, "failed")).toBe("needs");
	});

	it("keeps a failure in Needs you after it is read, until it is a day old", () => {
		const read = (failed: string) =>
			facts({ status: "failed", lastVisitedAt: at("10T11:59:00"), lastActivityAt: at(failed) });
		expect(threadSection(read("09T12:00:01"), NOW, 3, "failed")).toBe("needs");
		expect(threadSection(read("09T12:00:00"), NOW, 3, "failed")).toBe("active");
	});

	it.each(["failed", "blocked", "interrupted", "limited"] as const)(
		"settles a %s thread, and brings it back on new activity",
		(status) => {
			const t = facts({ status: "failed", autoResume: false, settledAt: at("10T10:00:00") });
			expect(threadSection(t, NOW, 3, status)).toBe("settled");
			expect(threadSection({ ...t, lastActivityAt: at("10T10:00:01") }, NOW, 3, status)).toBe("needs");
		},
	);

	it.each(["approval", "question"] as const)("keeps a settled thread's %s in Needs you", (status) => {
		const t = facts({ settledAt: at("10T11:00:00") });
		expect(threadSection(t, NOW, 3, status)).toBe("needs");
	});

	it("threadSection with status: 'done' unseen -> active", () => {
		const t = facts({ status: "completed", lastVisitedAt: null });
		expect(threadSection(t, NOW, 3, "done")).toBe("active");
	});
});

describe("unitsOf (#1020)", () => {
	const row = (
		id: string,
		section: "needs" | "active" | "settled",
		hour: number,
	) => ({
		id,
		section,
		lastActivityAt: new Date(Date.UTC(2026, 10, 10, hour)),
	});

	it("lists every thread, a started one included, as its own unit (#1101 cat 10)", () => {
		const units = unitsOf([
			{ ...row("child", "active", 3), rootId: "root" },
			row("other", "needs", 2),
			{ ...row("root", "active", 1), rootId: "root" },
		]);
		expect(units.map((u) => u.threads.map((t) => t.id))).toEqual([
			["other"],
			["child"],
			["root"],
		]);
		expect(units.map((u) => u.section)).toEqual(["needs", "active", "active"]);
	});
	it("orders units by section, then latest activity", () => {
		const units = unitsOf([
			row("old", "active", 1),
			row("new", "active", 8),
			row("ask", "needs", 0),
		]);
		expect(units.map((u) => u.threads[0]?.id)).toEqual(["ask", "new", "old"]);
	});
});
