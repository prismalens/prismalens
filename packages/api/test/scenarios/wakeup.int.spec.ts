// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { CanonicalEvent } from "@prismalens/contracts";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { ThreadLifecycleService } from "../../src/modules/threads/thread-lifecycle.service.js";
import { eventually, ScenarioApp } from "./support/scenario-app.js";
import { threadPath } from "@prismalens/contracts/thread-paths";

vi.setConfig({ testTimeout: 53_000 }); // slowest test 17577 ms; 3x, rounded up to the second, at least 5 s (#1154)

const pl = new ScenarioApp({ mcp: true });

beforeAll(async () => {
	await pl.boot();
	await pl.api("/settings/harness", { method: "PATCH", body: { harness: "opencode" } });
}, 60_000);

afterAll(async () => {
	await pl.dispose();
});

const events = async (id: string) =>
	(await pl.api<{ events: CanonicalEvent[] }>(`${threadPath(id)}/events?limit=200`)).events;

describe("Walk: the agent wakes its own thread later (#1024 spec B)", () => {
	it("Given pl_wakeup_schedule, When its time comes after the run ended, Then the thread resumes and the agent hears its own reason", async () => {
		const runId = await pl.startChat("RolloutSlow fake-session:wakeup");
		await eventually(async () => (await pl.investigation(runId)).status, (s) => s === "completed", "the first turn ends", 60_000);

		const scheduled = (await events(runId)).find((e) => e.kind === "wake_scheduled");
		expect(scheduled).toMatchObject({ wakeKind: "agent", reason: "Check the rollout of revision 42" });
		const db = await pl.prisma();
		const [wake] = await db.threadWake.findMany({ where: { investigationId: runId, kind: "agent", state: "pending" } });
		expect(wake?.at.getTime()).toBeGreaterThan(Date.now() + 9 * 60_000);
		// Its time comes: the lifecycle pass takes the thread up again.
		await db.threadWake.update({ where: { id: wake?.id ?? "" }, data: { at: new Date(Date.now() - 1000) } });
		await (await pl.sessions()).process();
		await pl.tick();
		const said = await eventually(
			async () => (await events(runId)).flatMap((e) => (e.kind === "agent_step" ? [e.text] : [])).join(""),
			(t) => t.includes("Back as planned"),
			"the agent hears the wake",
			60_000,
		);
		// The fake answers a wake in plain words, never its tool's name (15f3ed6a1).
		expect(said).toContain("Back as planned: Check the rollout of revision 42");
		expect(said).not.toContain("pl_wakeup_schedule");
	}, 180_000);

	it("Given a thread with its agent's wake pending, When the user settles it, Then the wake waits out Undo's window and is then cancelled; a wake left on a settled thread is cancelled too, and one a Stop holds stays pending", async () => {
		const runId = await pl.startChat("SettledSlow fake-session:wakeup");
		await eventually(async () => (await pl.investigation(runId)).status, (s) => s === "completed", "the first turn ends", 60_000);
		const db = await pl.prisma();
		const pending = () => db.threadWake.findMany({ where: { investigationId: runId, kind: "agent", state: "pending" } });
		expect(await pending()).toHaveLength(1);

		const settled = (await pl.api(`/threads/${runId}/settle`, { method: "POST", body: { settled: true } })) as {
			undoUntil: string;
		};
		// Inside Undo's window the wake stays; the teardown after it ends it (#1024 surface F).
		expect(await pending()).toHaveLength(1);
		const { ThreadLifecycleService: Lifecycle } = await import("../../src/modules/threads/thread-lifecycle.service.js");
		const lifecycle = pl.resolve<ThreadLifecycleService>(Lifecycle);
		if (!lifecycle) throw new Error("no lifecycle service");
		await lifecycle.teardownDue(new Date(Date.parse(settled.undoUntil) + 1));
		expect(await pending()).toEqual([]);

		// A wake that slipped past is ended at fire time on a settled thread, and kept for Resume on a stopped one.
		for (const [status, stoppedAt, state] of [
			["completed", null, "cancelled"],
			["cancelled", new Date(), "pending"],
		] as const) {
			await db.investigation.update({
				where: { id: runId },
				data: { status, ...(stoppedAt ? { settledAt: null } : {}) },
			});
			const wake = await db.threadWake.create({
				data: { investigationId: runId, kind: "agent", at: new Date(Date.now() - 1000), reason: "stale", payload: "{}", stoppedAt },
			});
			const before = (await events(runId)).length;
			await (await pl.sessions()).process();
			await pl.tick();
			expect((await db.threadWake.findUnique({ where: { id: wake.id } }))?.state).toBe(state);
			expect((await events(runId)).slice(before).some((e) => e.kind === "operator_message")).toBe(false);
		}
	}, 180_000);

	it("Given a settled thread the user reopens, When its agent schedules a wake, Then the wake takes the thread up again", async () => {
		const runId = await pl.startChat("ReopenedSlow fake-session:wakeup");
		await eventually(async () => (await pl.investigation(runId)).status, (s) => s === "completed", "the first turn ends", 60_000);
		await pl.api(`/threads/${runId}/settle`, { method: "POST", body: { settled: true } });
		// The user reopens it with a message: new activity after the settle.
		await pl.api(`${threadPath(runId)}/messages`, { method: "POST", body: { text: "Look again please", mode: "queue" } });
		await eventually(
			async () => (await events(runId)).some((e) => e.kind === "agent_step" && e.text.includes("Heard: Look again please")),
			Boolean,
			"the reopened thread answers",
			60_000,
		);
		await eventually(async () => (await pl.investigation(runId)).status, (s) => s === "completed", "the follow-up ends", 60_000);
		const db = await pl.prisma();
		const wake = await db.threadWake.create({
			data: { investigationId: runId, kind: "agent", at: new Date(Date.now() - 1000), reason: "Check after the reopen", payload: "{}" },
		});
		await (await pl.sessions()).process();
		await pl.tick();
		await eventually(
			async () => (await events(runId)).some((e) => e.kind === "agent_step" && e.text.includes("Heard: Check after the reopen")),
			Boolean,
			"the wake takes the reopened thread up",
			60_000,
		);
		expect((await db.threadWake.findUnique({ where: { id: wake.id } }))?.state).not.toBe("cancelled");
	}, 180_000);
});
