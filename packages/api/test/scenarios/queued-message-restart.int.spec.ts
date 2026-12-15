// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { CanonicalEvent } from "@prismalens/contracts";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
	eventually,
	type Investigation,
	ScenarioApp,
} from "./support/scenario-app.js";
import { threadPath } from "@prismalens/contracts/thread-paths";

vi.setConfig({ testTimeout: 46_000 }); // slowest test 15167 ms; 3x, rounded up to the second, at least 5 s (#1154)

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

// #937: a restart cut off on the Windows runner leaves no harness receipt, so the run is failed, not resumed;
// cause not yet found, so the Windows leg does not cover restart-resume.
describe("Walk: a queued message survives a restart as \"not delivered\" (#820)", () => {
	it("Given a run you started at Ask always that waits on an ask, with a queued message, When PrismaLens restarts, Then the message is not delivered and the ask is answered (#820)", async () => {
		const runId = await pl.startChat("BooksListSlow fake-session:ask");

		await eventually(
			() => pl.api<InvestigationWithApproval>(`${threadPath(runId)}`),
			(i) => Boolean(i.awaitingApprovalAt),
			"awaitingApprovalAt to be set",
			30_000,
		);

		const queuedResponse = await pl.api<{ state: string; messageId: string }>(
			`${threadPath(runId)}/messages`,
			{
				method: "POST",
				body: { text: "Also check the pool size.", mode: "queue" },
			},
		);
		expect(queuedResponse.state).toBe("queued");
		expect(typeof queuedResponse.messageId).toBe("string");
		expect(queuedResponse.messageId).toMatch(
			/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
		);
		const messageId = queuedResponse.messageId;

		await eventually(
			async () => {
				const page = await pl.api<{ events: CanonicalEvent[] }>(
					`${threadPath(runId)}/events`,
				);
				return page.events.find(
					(e) =>
						e.kind === "message_queued" &&
						e.messageId === messageId &&
						e.text === "Also check the pool size.",
				);
			},
			(e) => Boolean(e),
			"message_queued event in events",
			30_000,
		);

		await pl.stop();
		await pl.boot();

		const eventsAfterRestart = await eventually(
			async () => {
				const page = await pl.api<{ events: CanonicalEvent[] }>(
					`${threadPath(runId)}/events`,
				);
				return page.events;
			},
			(events) =>
				events.some(
					(e) =>
						e.kind === "operator_message" &&
						e.messageId === messageId &&
						e.delivered === false,
				),
			"operator_message event with delivered: false",
			30_000,
		);

		const deliveredTrue = eventsAfterRestart.find(
			(e) =>
				e.kind === "operator_message" &&
				e.messageId === messageId &&
				e.delivered === true,
		);
		expect(deliveredTrue).toBeUndefined();

		const askEvent = eventsAfterRestart.find((e) => e.kind === "permission_ask");
		expect(askEvent).toBeDefined();
		if (!askEvent || askEvent.kind !== "permission_ask") {
			throw new Error("expected permission_ask event");
		}

		const answerEvent = eventsAfterRestart.find(
			(e) => e.kind === "permission_answer" && e.askId === askEvent.askId,
		);
		expect(answerEvent).toBeDefined();
		if (!answerEvent || answerEvent.kind !== "permission_answer") {
			throw new Error("expected permission_answer event");
		}
		expect(["stopped", "restarted"]).toContain(answerEvent.outcome);
	}, 60_000);
});
