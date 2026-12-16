// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	CanonicalEvent,
} from "@prismalens/contracts";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
	type FakeAlertmanager,
	startFakeAlertmanager,
} from "../../../../scripts/fakes/fake-alertmanager.mjs";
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
	it("Given a schedule with no access level of its own, When its run asks, Then it records accessLevel auto and runs on without an approval (#673)", async () => {
		const runId = await pl.scheduledRun("Ledger check", "Check the ledger fake-session:ask");
		const done = await eventually(
			() => pl.api<InvestigationWithApproval>(threadPath(runId)),
			(i) => i.status === "completed",
			"the run to complete without waiting for approval",
			30_000,
		);
		expect(done.accessLevel).toBe("auto");
		expect(done.awaitingApprovalAt).toBeNull();
	}, 60_000);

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
		expect(askEvent.title).toBe("Write /tmp/pl-ask-probe.txt");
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
		expect(askEvent.title).toBe("Write /tmp/pl-ask-probe.txt");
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

	it("Given a schedule set to decide, When its run asks, Then the run completes, awaitingApprovalAt is null at completion, accessLevel is auto, and its one permission answer is unattended", async () => {
		const runId = await pl.scheduledRun("Payments check", "Check payments fake-session:ask");
		const done = await eventually(
			() => pl.api<InvestigationWithApproval>(threadPath(runId)),
			(i) => i.status === "completed",
			"the run to complete without waiting for approval",
			30_000,
		);
		expect(done.awaitingApprovalAt).toBeNull();
		expect(done.accessLevel).toBe("auto");

		const { events } = await pl.api<{ events: CanonicalEvent[] }>(
			`${threadPath(runId)}/events`,
		);
		expect(
			events.flatMap((e) => (e.kind === "permission_answer" ? [e.outcome] : [])),
		).toEqual(["unattended"]);
		// The turn went on past the ask to its last words.
		expect(
			events.flatMap((e) => (e.kind === "agent_step" ? [e.text] : [])).join(""),
		).toContain("Commit `d37d888` dropped an index");
	}, 60_000);
});

describe("An alert's run whose agent asks", () => {
	let am: FakeAlertmanager;
	beforeAll(async () => {
		am = await startFakeAlertmanager();
	});
	afterAll(async () => {
		await am.close();
	});

	it("Given a critical fake-session:ask alert, When the run it starts asks, Then the run completes with a report", async () => {
		await pl.serviceWithRepo("payments");
		const alert = am.fire({
			labels: {
				alertname: "PaymentsSlow fake-session:ask",
				service: "payments",
				severity: "critical",
			},
			annotations: { summary: "payments latency" },
		});
		expect(
			(await am.post(pl.webhookUrl, pl.webhookToken)).status,
		).toBeLessThan(300);

		const [incident] = await eventually(
			() => pl.incidentFor(alert.fingerprint),
			(found) => found.length === 1,
			"an incident carrying the alert",
		);
		const [run] = await eventually(
			() => pl.investigations(incident.id),
			(runs) => runs.length === 1,
			"the run the alert started",
		);

		const done = await eventually(
			() => pl.api<InvestigationWithApproval>(`${threadPath(run.id)}`),
			(i) => i.status === "completed",
			"the run to complete without waiting for approval",
			30_000,
		);
		expect(done.report?.rootCause).toContain("d37d888");
	}, 60_000);
});
