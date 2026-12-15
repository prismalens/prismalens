// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { randomUUID } from "node:crypto";
import type { CanonicalEvent } from "@prismalens/contracts";
import { threadPath } from "@prismalens/contracts/thread-paths";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { releaseRun } from "../../../../scripts/fakes/fake-acp-agent.mjs";
import { eventually, ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 33_000 });

const pl = new ScenarioApp();

beforeAll(async () => {
	await pl.boot();
}, 60_000);

afterAll(async () => {
	await pl.dispose();
}, 30_000);

const count = () => pl.api<{ count: number }>("/threads/working-count");

/** A thread a person starts from the composer: no subject, one first message. */
async function personThread(
	text: string,
	accessLevel?: "supervised",
): Promise<string> {
	const started = await pl.api<{ investigationId: string }>("/threads", {
		method: "POST",
		body: {
			subject: { kind: "none" },
			text,
			...(accessLevel ? { accessLevel } : {}),
		},
	});
	return started.investigationId;
}

const eventsOf = async (id: string): Promise<CanonicalEvent[]> =>
	(
		await pl.api<{ events: CanonicalEvent[] }>(
			`${threadPath(id)}/events?limit=200`,
		)
	).events;

describe("GET /threads/working-count", () => {
	it("Given a person's turn held mid-work, When the count is read, Then it is 1, and it is 0 once the turn completes", async () => {
		const hold = `hold-${randomUUID().slice(0, 8)}`;
		const id = await personThread(
			`Please look into books fake-session:live ${hold}`,
		);
		try {
			await eventually(
				async () =>
					(await eventsOf(id)).filter(
						(e) =>
							e.kind === "tool_result" &&
							(e.result as { toolCallId?: string })?.toolCallId ===
								"toolu_live",
					),
				(found) => found.length === 1,
				"the turn to be under way",
				30_000,
			);
			expect(
				await eventually(
					count,
					(c) => c.count === 1,
					"the held turn to count as working",
				),
			).toEqual({ count: 1 });
		} finally {
			releaseRun(hold, pl.fakeState);
		}
		await eventually(
			() => pl.api<{ status: string }>(threadPath(id)),
			(i) => i.status === "completed",
			"the held turn to complete",
			30_000,
		);
		expect(
			await eventually(count, (c) => c.count === 0, "the count to drop"),
		).toEqual({ count: 0 });
	}, 60_000);

	it("Given a person's supervised turn parked on an ask, When the count is read, Then it is 0, and it is 0 again after the ask is answered and the turn completes", async () => {
		const id = await personThread(
			"Please look into ledger fake-session:ask",
			"supervised",
		);

		await eventually(
			() =>
				pl.api<{ awaitingApprovalAt?: string | null }>(threadPath(id)),
			(i) => typeof i.awaitingApprovalAt === "string",
			"the turn to park on its ask",
			30_000,
		);
		expect(await count()).toEqual({ count: 0 });

		const asks = (await eventsOf(id)).filter(
			(e) => e.kind === "permission_ask",
		);
		expect(asks).toHaveLength(1);
		const [ask] = asks;
		if (ask?.kind !== "permission_ask") throw new Error("no permission_ask");
		expect(
			await pl.api(`${threadPath(id)}/asks/${ask.askId}`, {
				method: "POST",
				body: { decision: "approve" },
			}),
		).toEqual({ outcome: "approved" });

		await eventually(
			() => pl.api<{ status: string }>(threadPath(id)),
			(i) => i.status === "completed",
			"the turn to complete",
			30_000,
		);
		expect(
			await eventually(count, (c) => c.count === 0, "the count to settle"),
		).toEqual({ count: 0 });
	}, 60_000);
});
