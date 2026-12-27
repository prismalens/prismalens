// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	CanonicalEvent,
} from "@prismalens/contracts";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { fakeEffects } from "../../../../scripts/fakes/fake-acp-agent.mjs";
import {
	eventually,
	type Investigation,
	ScenarioApp,
} from "./support/scenario-app.js";
import { threadPath } from "@prismalens/contracts/thread-paths";

vi.setConfig({ testTimeout: 33_000 }); // slowest test 10915 ms; 3x, rounded up to the second, at least 5 s (#1154)

const pl = new ScenarioApp();

beforeAll(async () => {
	await pl.boot();
}, 60_000);

afterAll(async () => {
	await pl.dispose();
});

interface InvestigationWithApproval extends Investigation {
	awaitingApprovalAt?: string | null;
	accessLevel?: string | null;
}

describe("Walk: an ask answered end to end (#673 w21)", () => {
	it("Given a supervised chat, When the agent asks permission and operator approves, Then the run completes and a second answer returns 409", async () => {
		const runId = await pl.startChat("fake-session:ask");

		const waiting = await eventually(
			() => pl.api<InvestigationWithApproval>(threadPath(runId)),
			(i) => Boolean(i.awaitingApprovalAt),
			"awaitingApprovalAt to be set",
			30_000,
		);
		expect(waiting.awaitingApprovalAt).toBeTruthy();

		const askEvent = await eventually(
			async () => {
				const page = await pl.api<{ events: CanonicalEvent[] }>(
					`${threadPath(runId)}/events`,
				);
				return page.events.find((e) => e.kind === "permission_ask");
			},
			(e) => Boolean(e),
			"permission_ask event in events",
			30_000,
		);
		if (!askEvent || askEvent.kind !== "permission_ask") {
			throw new Error("expected permission_ask event");
		}
		expect(askEvent.title).toBe("Write pl-ask-probe.txt");
		const askId = askEvent.askId;

		const answer = await pl.api<{ outcome: string }>(
			`${threadPath(runId)}/asks/${askId}`,
			{
				method: "POST",
				body: { decision: "approve" },
			},
		);
		expect(answer).toEqual({ outcome: "approved" });

		const done = await eventually(
			() => pl.api<InvestigationWithApproval>(threadPath(runId)),
			(i) => i.status === "completed" && i.awaitingApprovalAt === null,
			"the run to complete with awaitingApprovalAt null",
			30_000,
		);
		expect(done.status).toBe("completed");
		expect(done.awaitingApprovalAt).toBeNull();

		await expect(
			pl.api(`${threadPath(runId)}/asks/${askId}`, {
				method: "POST",
				body: { decision: "approve" },
			}),
		).rejects.toThrow(/409/);
	}, 60_000);

	it("Given a supervised chat, When the operator denies permission, Then permission_answer outcome is denied and the run still completes", async () => {
		const runId = await pl.startChat("fake-session:ask");

		await eventually(
			() => pl.api<InvestigationWithApproval>(threadPath(runId)),
			(i) => Boolean(i.awaitingApprovalAt),
			"awaitingApprovalAt to be set",
			30_000,
		);

		const askEvent = await eventually(
			async () => {
				const page = await pl.api<{ events: CanonicalEvent[] }>(
					`${threadPath(runId)}/events`,
				);
				return page.events.find((e) => e.kind === "permission_ask");
			},
			(e) => Boolean(e),
			"permission_ask event in events",
			30_000,
		);
		if (!askEvent || askEvent.kind !== "permission_ask") {
			throw new Error("expected permission_ask event");
		}
		expect(askEvent.title).toBe("Write pl-ask-probe.txt");
		const askId = askEvent.askId;

		const answer = await pl.api<{ outcome: string }>(
			`${threadPath(runId)}/asks/${askId}`,
			{
				method: "POST",
				body: { decision: "deny" },
			},
		);
		expect(answer).toEqual({ outcome: "denied" });

		const done = await eventually(
			() => pl.api<InvestigationWithApproval>(threadPath(runId)),
			(i) => i.status === "completed" && i.awaitingApprovalAt === null,
			"the run to complete with awaitingApprovalAt null",
			30_000,
		);
		expect(done.status).toBe("completed");

		const afterEvents = await pl.api<{ events: CanonicalEvent[] }>(
			`${threadPath(runId)}/events`,
		);
		const answerEvent = afterEvents.events.find(
			(e) => e.kind === "permission_answer" && e.askId === askId,
		);
		if (!answerEvent || answerEvent.kind !== "permission_answer") {
			throw new Error("expected permission_answer event");
		}
		expect(answerEvent.outcome).toBe("denied");
	}, 60_000);

	it("Given a schedule, When its run asks, Then it waits like a person's thread and completes once approved", async () => {
		const runId = await pl.scheduledRun("Payments check", "Check payments fake-session:ask");
		const waiting = await eventually(
			() => pl.api<InvestigationWithApproval>(threadPath(runId)),
			(i) => !!i.awaitingApprovalAt,
			"the scheduled run to wait for approval",
			30_000,
		);
		expect({ status: waiting.status, accessLevel: waiting.accessLevel }).toEqual({ status: "running", accessLevel: "supervised" });
		const eventsOf = async () =>
			(await pl.api<{ events: CanonicalEvent[] }>(`${threadPath(runId)}/events`)).events;
		const ask = (await eventsOf()).find((e) => e.kind === "permission_ask");
		if (ask?.kind !== "permission_ask") throw new Error("expected permission_ask event");

		const answer = await pl.api<{ outcome: string }>(`${threadPath(runId)}/asks/${ask.askId}`, {
			method: "POST",
			body: { decision: "approve" },
		});
		expect(answer).toEqual({ outcome: "approved" });
		await eventually(
			() => pl.api<InvestigationWithApproval>(threadPath(runId)),
			(i) => i.status === "completed",
			"the run to complete after the approval",
			30_000,
		);
		const events = await eventsOf();
		expect(events.flatMap((e) => (e.kind === "permission_answer" ? [e.outcome] : []))).toEqual(["approved"]);
		expect(events.flatMap((e) => (e.kind === "agent_step" ? [e.text] : [])).join("")).toContain("Commit `d37d888` dropped an index");
	}, 60_000);

	it("Given Settings names another level, When a schedule that picked none runs, Then the run takes the level Settings names", async () => {
		await pl.api("/settings/harness", { method: "PATCH", body: { accessLevels: { "claude-code": "auto-edits" } } });
		try {
			const runId = await pl.scheduledRun("Level check", "Check the level");
			const done = await eventually(
				() => pl.api<InvestigationWithApproval>(threadPath(runId)),
				(i) => i.status === "completed",
				"the scheduled run to complete",
				30_000,
			);
			expect(done.accessLevel).toBe("auto-edits");
		} finally {
			await pl.api("/settings/harness", { method: "PATCH", body: { accessLevels: { "claude-code": null } } });
		}
	}, 60_000);
});

describe("Walk: Auto on an agent with no reviewer of its own", () => {
	it("Given a person's thread at Auto on OpenCode, When the agent asks to run git push, Then a card opens saying Auto passed it on, and approving it runs the push exactly once", async () => {
		const pushes = () =>
			fakeEffects(pl.fakeState)
				.filter((e) => e.toolCallId === "call_push_1")
				.map((e) => e.toolCallId);
		const before = (await pl.api<{ harness: string }>("/settings/harness")).harness;
		await pl.api("/settings/harness", { method: "PATCH", body: { harness: "opencode" } });
		try {
			const runId = await pl.startChat("pushing fake-session:opencode-ask-push", "auto");
			const ask = await eventually(
				async () => {
					const page = await pl.api<{ events: CanonicalEvent[] }>(`${threadPath(runId)}/events`);
					return page.events.find((e) => e.kind === "permission_ask");
				},
				(e) => Boolean(e),
				"the card for git push",
				30_000,
			);
			if (ask?.kind !== "permission_ask") throw new Error("expected permission_ask event");
			expect(ask).toMatchObject({ title: "git push", why: "auto_passed_on" });
			expect(pushes()).toEqual([]);

			const answer = await pl.api<{ outcome: string }>(`${threadPath(runId)}/asks/${ask.askId}`, {
				method: "POST",
				body: { decision: "approve" },
			});
			expect(answer).toEqual({ outcome: "approved" });
			await eventually(
				() => pl.api<InvestigationWithApproval>(threadPath(runId)),
				(i) => i.status === "completed",
				"the run to complete after the approval",
				30_000,
			);
			expect(pushes()).toEqual(["call_push_1"]);
		} finally {
			await pl.api("/settings/harness", { method: "PATCH", body: { harness: before } });
		}
	}, 60_000);
});
