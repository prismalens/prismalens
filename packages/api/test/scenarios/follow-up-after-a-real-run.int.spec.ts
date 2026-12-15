// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { eventually, type Investigation, ScenarioApp } from "./support/scenario-app.js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
	type FakeAlertmanager,
	startFakeAlertmanager,
} from "../../../../scripts/fakes/fake-alertmanager.mjs";
import { threadPath } from "@prismalens/contracts/thread-paths";

vi.setConfig({ testTimeout: 29_000 }); // slowest test 9451 ms; 3x, rounded up to the second, at least 5 s (#1154)

const pl = new ScenarioApp();

beforeAll(async () => {
	await pl.boot();
}, 60_000);
afterAll(async () => {
	await pl.dispose();
});

const finished = (i: Investigation) => !["pending", "running"].includes(i.status);

describe("Walk f22: a follow-up after a real finished run", () => {
	it("When the operator sends a follow-up on a finished chat, Then it is accepted and answered in the same conversation", async () => {
		const id = await pl.startChat("fake-session:success Inspect the checkout");
		const run = await eventually(
			() => pl.investigation(id),
			finished,
			"the initial chat to finish",
			30_000,
		);
		expect(run.status).toBe("completed");

		const sent = await pl.api<{ state: string }>(`${threadPath(run.id)}/messages`, {
			method: "POST",
			body: { text: "Was anything else deployed?" },
		});
		expect(sent.state).toBe("resumed");

		await eventually(
			() => pl.investigation(run.id),
			(i) => i.status === "completed",
			"the follow-up turn to finish",
			30_000,
		);
		const events = await pl.api<unknown>(`${threadPath(run.id)}/events`);
		expect(JSON.stringify(events)).toContain("On your question");
	}, 60_000);
});

it("a scheduled report records the cause the agent found", async () => {
	const id = await pl.scheduledRun("Books", "BooksListSlow fake-session:success", { report: true });
	const done = await eventually(() => pl.investigation(id), finished, "the scheduled report", 30_000);
	expect(done.status).toBe("completed");
	expect(done.report?.rootCause).toContain("d37d888");
});

describe("An alert's run", () => {
	let am: FakeAlertmanager;
	beforeAll(async () => {
		am = await startFakeAlertmanager();
	});
	afterAll(async () => {
		await am.close();
	});

	it("Given a service with a repository, When its alert fires by webhook, Then an incident opens and its run completes with a report", async () => {
		await pl.serviceWithRepo("books");
		const alert = am.fire({
			labels: { alertname: "BooksListSlow", service: "books", severity: "critical" },
			annotations: { summary: "p99 of GET /books above 2s" },
		});
		expect((await am.post(pl.webhookUrl, pl.webhookToken)).status).toBeLessThan(300);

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
		const done = await eventually(() => pl.investigation(run.id), finished, "the run to finish", 30_000);
		expect(done.status).toBe("completed");
		expect(done.report?.rootCause).toContain("d37d888");
	}, 60_000);
});
