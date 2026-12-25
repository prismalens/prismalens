// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ThreadRow, ThreadStatusInfo } from "@prismalens/contracts";
import { act } from "react";
import { expect, it, vi } from "vitest";
import type { ListNode } from "@/lib/thread-list";
import { loadCronWords } from "@/lib/thread-status";
import { renderWithApp } from "@/test/render";
import { Peek } from "./RowPeek";
import { StatusLabel } from "./ThreadStatus";

const gate = vi.hoisted(() => {
	let open = () => {};
	const opened = new Promise<void>((done) => {
		open = done;
	});
	return { opened, open: () => open() };
});
vi.mock("cronstrue", async (original) => {
	await gate.opened;
	return original();
});

const INFO: ThreadStatusInfo = {
	status: "waiting",
	waitingOn: { kind: "cron", schedule: "0 9 * * 1-5", nextAt: null },
};
const AT = "2026-11-12T10:00:00.000Z";
const THREAD = {
	id: "t",
	title: "Thread",
	status: "completed",
	kind: "chat",
	createdAt: AT,
	updatedAt: AT,
	lastActivityAt: AT,
	lastVisitedAt: AT,
	settledAt: null,
	unseen: false,
	latestText: null,
	projectName: null,
	section: "active",
} as unknown as ThreadRow;
const NODE: ListNode = {
	id: "t",
	thread: THREAD,
	info: INFO,
	at: Date.parse(AT),
	unit: { section: "active", threads: [THREAD] },
};

it("a header label and a row's card drawn before the schedule's words load both change to them", async () => {
	await renderWithApp(
		<>
			<div data-testid="label">
				<StatusLabel info={INFO} now={0} />
			</div>
			<div data-testid="card">
				<Peek node={NODE} now={Date.parse(AT)} titled={false} />
			</div>
		</>,
	);
	const text = (id: string) =>
		document.querySelector(`[data-testid=${id}]`)?.textContent;
	expect(text("label")).toContain("Cron 0 9 * * 1-5");
	expect(text("card")).toContain("Cron 0 9 * * 1-5");

	await act(async () => {
		gate.open();
		await loadCronWords();
	});

	expect(text("label")).toContain("At 09:00 AM, Monday through Friday");
	expect(text("card")).toContain("At 09:00 AM, Monday through Friday");
});
