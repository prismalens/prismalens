// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ThreadRow, ThreadStatusInfo, ThreadUnit } from "@prismalens/contracts";
import { describe, expect, it } from "vitest";
import { fixActionId } from "@/components/kit/Status";
import type { ListNode } from "@/lib/thread-list";
import { causeOf } from "./needs-cause";

function node(
	info: ThreadStatusInfo,
	error: string | null = null,
): ListNode {
	const thread = {
		id: "t-1",
		title: "Thread",
		status: "completed",
		kind: "chat",
		origin: "local",
		schemaVersion: 1,
		createdAt: "2026-11-12T10:00:00.000Z",
		updatedAt: "2026-11-12T10:00:00.000Z",
		lastActivityAt: "2026-11-12T10:00:00.000Z",
		lastVisitedAt: "2026-11-12T10:00:00.000Z",
		settledAt: null,
		unseen: false,
		latestText: null,
		projectName: null,
		titleSetBy: null,
		serviceName: null,
		harness: "codex",
		error,
		state: info,
	} as unknown as ThreadRow;
	const unit: ThreadUnit = { section: "needs", incident: null, threads: [thread] };
	return { id: thread.id, thread, info, at: 0, unit };
}

describe("causeOf and fixActionId for interrupted sign-in cuts (#1334)", () => {
	it("returns sign_in from causeOf when an interrupted thread has cause sign_in", () => {
		expect(
			causeOf(node({ status: "interrupted", turnId: "t-1", cause: "sign_in" })),
		).toBe("sign_in");
	});

	it.each(["restart", "agent_exit", "sleep", "reopen", undefined] as const)(
		"returns null from causeOf for an interrupted thread with cause %s",
		(cause) => {
			expect(
				causeOf(
					node(
						cause
							? { status: "interrupted", turnId: "t-1", cause }
							: { status: "interrupted", turnId: "t-1" },
					),
				),
			).toBeNull();
		},
	);

	it("keeps returning sign_in from causeOf for a failed thread whose error reads as sign-in", () => {
		expect(
			causeOf(node({ status: "failed" }, "Not logged in")),
		).toBe("sign_in");
	});

	it("maps interrupted + sign_in to needs.signIn in fixActionId", () => {
		expect(fixActionId("interrupted", "sign_in")).toBe("needs.signIn");
	});

	it.each([null, undefined, "restart", "agent_exit", "sleep", "reopen"] as const)(
		"keeps needs.resume in fixActionId for interrupted with cause %s",
		(cause) => {
			expect(fixActionId("interrupted", cause)).toBe("needs.resume");
		},
	);
});
