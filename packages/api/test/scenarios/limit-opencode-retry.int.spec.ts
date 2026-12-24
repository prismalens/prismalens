// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { threadPath } from "@prismalens/contracts/thread-paths";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eventually, ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 90_000 });

const pl = new ScenarioApp();

beforeAll(async () => {
	await pl.boot();
	await pl.api("/settings/harness", { method: "PATCH", body: { harness: "opencode" } });
}, 60_000);
afterAll(async () => {
	await pl.dispose();
});

type Thread = {
	session: {
		limit?: { resetsAt?: string | null; nextAttemptAt?: string; attempts: number; autoResume: boolean };
	};
};

const WAIT_MS = 4_363_000;

describe("OpenCode's own retry wait becomes a scheduled resume", () => {
	it("leaves the thread limited, resetting when OpenCode would retry, with a limit wake then", async () => {
		const asked = Date.now();
		const id = await pl.startChat("BooksSlow fake-session:limit-opencode-retry", "auto");
		const run = await eventually(
			() => pl.investigation(id),
			(i) => !["pending", "running"].includes(i.status),
			"the turn to end on the retry wait",
			30_000,
		);
		expect(run).toMatchObject({ status: "failed", endReason: "limited" });
		const { session } = await eventually(
			() => pl.api<Thread>(`${threadPath(id)}`),
			(t) => !!t.session.limit?.nextAttemptAt,
			"the limit wake",
			10_000,
		);
		const resetsAt = Date.parse(session.limit?.resetsAt ?? "");
		expect(resetsAt).toBeGreaterThanOrEqual(asked + WAIT_MS - 5_000);
		expect(resetsAt).toBeLessThanOrEqual(Date.now() + WAIT_MS + 5_000);
		expect(session.limit).toMatchObject({
			// The limit wake's own grace after a reset (RESET_GRACE_MS).
			nextAttemptAt: new Date(resetsAt + 2 * 60_000).toISOString(),
			autoResume: true,
			attempts: 1,
		});
		const { events } = await pl.api<{ events: Array<Record<string, unknown>> }>(
			`${threadPath(id)}/events?limit=200`,
		);
		expect(events.filter((e) => e.kind === "resume_scheduled").map((e) => e.wakeKind)).toEqual(["limit"]);
	});
});
