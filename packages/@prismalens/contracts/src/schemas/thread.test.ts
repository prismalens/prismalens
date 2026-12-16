// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import {
	InvestigationContextSchema,
	InvestigationJobDataSchema,
	threadChatContext,
} from "./investigation.js";
import { AddRepositorySourceSchema } from "./repository.js";
import {
	ForkThreadSchema,
	SettleThreadSchema,
	StartThreadSchema,
	ThreadListQuerySchema,
} from "./thread.js";

const REPO = "11111111-1111-4111-8111-111111111111";

describe("threads on a project, a service or nothing (#1020)", () => {
	it("a coding chat's context has no alert and needs none", () => {
		const built = threadChatContext(
			{ subject: "project", name: "shop" },
			{ telemetry: { prometheusUrl: "http://prom:9090" } },
		);
		expect(InvestigationContextSchema.parse(built)).toMatchObject({
			mode: "project-chat",
			alerts: [],
			thread: { subject: "project", name: "shop" },
		});
		expect(built.service).toBeUndefined();
		expect(
			threadChatContext({ subject: "service", name: "checkout" }, { service: { name: "checkout" } }).service,
		).toEqual({ name: "checkout" });
	});

	it("still refuses an incident context with no alert", () => {
		expect(InvestigationContextSchema.safeParse({ alerts: [] }).success).toBe(false);
	});

	it("a job carries the thread's frozen subject", () => {
		const job = InvestigationJobDataSchema.parse({
			incidentId: null,
			threadId: "inv",
			thread: { subject: "project", repositoryId: REPO, serviceId: null, name: "shop", repos: [] },
			kind: "chat",
			chat: { text: "hi" },
		});
		expect(job.thread?.subject).toBe("project");
	});

	it("accepts report kind on a start", () => {
		expect(StartThreadSchema.parse({ subject: { kind: "none" }, text: "Look", kind: "report" })).toMatchObject({ kind: "report" });
	});

	it("rejects investigation kind on a start", () => {
		expect(StartThreadSchema.safeParse({ subject: { kind: "none" }, text: "Look", kind: "investigation" }).success).toBe(false);
	});

	it("starts with a subject and a message; files ride under a draft key", () => {
		expect(
			StartThreadSchema.parse({ subject: { kind: "project", repositoryId: REPO }, text: "  hi  " }).text,
		).toBe("hi");
		expect(StartThreadSchema.safeParse({ subject: { kind: "none" }, text: "" }).success).toBe(false);
		expect(StartThreadSchema.safeParse({ subject: { kind: "project" }, text: "hi" }).success).toBe(false);
		expect(ThreadListQuerySchema.parse({ repositoryId: REPO }).limit).toBe(50);
	});

	it("starts a helper from an empty page only with no subject (#1020)", () => {
		expect(StartThreadSchema.parse({ subject: { kind: "none" }, text: "hi", place: "services" }).place).toBe("services");
		expect(
			StartThreadSchema.safeParse({ subject: { kind: "project", repositoryId: REPO }, text: "hi", place: "services" })
				.success,
		).toBe(false);
		expect(StartThreadSchema.safeParse({ subject: { kind: "none" }, text: "hi", place: "settings" }).success).toBe(
			false,
		);
		expect(threadChatContext({ subject: "none", place: "services" }).thread).toEqual({
			subject: "none",
			place: "services",
		});
	});

	it("starts in an existing worktree by its path, alone or beside workIn checkout", () => {
		const subject = { kind: "project", repositoryId: REPO };
		expect(StartThreadSchema.parse({ subject, text: "hi", worktree: "C:/work/shop-fix" }).worktree).toBe(
			"C:/work/shop-fix",
		);
		expect(
			StartThreadSchema.parse({ subject, text: "hi", workIn: "checkout", worktree: "C:/work/shop-fix" }),
		).toMatchObject({ workIn: "checkout", worktree: "C:/work/shop-fix" });
		expect(StartThreadSchema.parse({ subject, text: "hi" })).not.toHaveProperty("worktree");
	});

	it("takes rememberWorkIn as a boolean beside workIn, and refuses anything else", () => {
		const subject = { kind: "project", repositoryId: REPO };
		expect(
			StartThreadSchema.parse({ subject, text: "hi", workIn: "worktree", rememberWorkIn: false }),
		).toMatchObject({ workIn: "worktree", rememberWorkIn: false });
		expect(StartThreadSchema.parse({ subject, text: "hi", rememberWorkIn: true }).rememberWorkIn).toBe(true);
		expect(StartThreadSchema.parse({ subject, text: "hi" })).not.toHaveProperty("rememberWorkIn");
		const refused = StartThreadSchema.safeParse({ subject, text: "hi", rememberWorkIn: "no" });
		expect(refused.success).toBe(false);
		expect(refused.error?.issues.map((i) => i.path)).toEqual([["rememberWorkIn"]]);
	});

	it("refuses a worktree beside workIn worktree, naming the field and the choice", () => {
		const refused = StartThreadSchema.safeParse({
			subject: { kind: "project", repositoryId: REPO },
			text: "hi",
			workIn: "worktree",
			worktree: "C:/work/shop-fix",
		});
		expect(refused.success).toBe(false);
		expect(refused.error?.issues.map((i) => [i.path, i.message])).toEqual([
			[["worktree"], "Pick a new worktree or an existing one, not both."],
		]);
	});

	it("refuses an empty worktree path", () => {
		const refused = StartThreadSchema.safeParse({
			subject: { kind: "project", repositoryId: REPO },
			text: "hi",
			worktree: "",
		});
		expect(refused.success).toBe(false);
		expect(refused.error?.issues.map((i) => i.path)).toEqual([["worktree"]]);
	});

	it("adds a project with no service", () => {
		expect(AddRepositorySourceSchema.parse({ source: "/code/shop" })).toEqual({ source: "/code/shop" });
	});

	it("an Undo can restore more than 10,000 settled states, as Settle may return that many", () => {
		const restore = Array.from({ length: 10_001 }, (_, i) => ({
			id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
			settledAt: null,
		}));
		const parsed = SettleThreadSchema.parse({ id: REPO, settled: false, restore });
		expect(parsed.restore).toHaveLength(10_001);
	});
});

describe("a fork's permission level (COMP1)", () => {
	it("ForkThreadSchema keeps accessLevel", () => {
		expect(
			ForkThreadSchema.parse({
				id: REPO,
				mode: "fork",
				text: "carry on",
				accessLevel: "auto",
			}),
		).toEqual({
			id: REPO,
			mode: "fork",
			text: "carry on",
			accessLevel: "auto",
		});
	});
});

// A retry is its own mode, so an API that predates it refuses the request instead of stripping a flag.
describe("retrying a first message", () => {
	it("ForkThreadSchema accepts a retry with no text and keeps its mode, and still refuses an empty fork", () => {
		expect(ForkThreadSchema.safeParse({ id: REPO, mode: "retry", text: "" }).data).toEqual({
			id: REPO,
			mode: "retry",
			text: "",
		});
		expect(
			ForkThreadSchema.safeParse({ id: REPO, mode: "fork", text: "" }).error?.issues.map((i) => [i.path, i.message]),
		).toEqual([[["text"], "Enter a message of up to 4000 characters."]]);
	});
});
