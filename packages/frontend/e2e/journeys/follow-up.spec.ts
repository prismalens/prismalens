// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:thread

import { expect } from "@playwright/test";
import type { CanonicalEvent } from "@prismalens/contracts";
import { threadPath } from "@prismalens/contracts/thread-paths";
import { test } from "../steps/fixtures";
import {
	deliverLive,
	eventFactory,
	hideQueryDevtools,
	INVESTIGATION_ID,
	installStreamDouble,
	RUN_ID,
	serveChat,
} from "./live-stream-fixtures";

test.describe("#752 — a follow-up on a finished chat", () => {
	test.beforeEach(({ page }) => hideQueryDevtools(page));

	test("sends, marks the resumed session, streams the answer, keeps the original message", async ({
		page,
	}) => {
		let status = "completed";
		await installStreamDouble(page);
		const history = eventFactory("root");
		await serveChat(
			page,
			[
				history.agentStep("scout", "Mapping the connection pool"),
				history.branchDone(),
			],
			() => ({ status, liveTurn: status === "running" ? "answer" : null }),
		);
		let sent: Record<string, unknown> | null = null;
		await page.route(
			(url) => url.pathname === `/api${threadPath(INVESTIGATION_ID)}/messages`,
			async (route) => {
				sent = route.request().postDataJSON() as Record<string, unknown>;
				status = "running";
				await route.fulfill({
					status: 202,
					contentType: "application/json",
					body: JSON.stringify({ state: "resumed" }),
				});
			},
		);

		await page.goto(`/threads/${INVESTIGATION_ID}`);
		const original = page.getByText("Mapping the connection pool", {
			exact: true,
		});
		await expect(original).toBeVisible();

		const input = page.getByTestId("composer-input");
		await expect(input).toBeVisible({ timeout: 15_000 });
		await input.fill("Why did the pool saturate at 14:02?");
		await input.press("Enter");

		await expect
			.poll(() => sent)
			.toMatchObject({
				text: "Why did the pool saturate at 14:02?",
				kind: "chat",
			});
		await expect(input).toBeEmpty();
		// The refetch reads `running`, so the stream double opens.
		await expect
			.poll(() => page.evaluate(() => window.__liveStream.sources.length))
			.toBeGreaterThan(0);

		const base = { runId: RUN_ID, branchId: "root", path: [] as string[] };
		const at = () => new Date().toISOString();
		const resumed: CanonicalEvent = {
			kind: "operator_message",
			...base,
			seq: 10,
			ts: at(),
			text: "Why did the pool saturate at 14:02?",
			mode: "queue",
			delivered: true,
			resumed: [{ name: "checkout-api", head: "1a2b3c4d5e6f" }],
		};
		await deliverLive(page, INVESTIGATION_ID, resumed);
		await deliverLive(page, INVESTIGATION_ID, {
			kind: "agent_step",
			...base,
			seq: 11,
			ts: at(),
			label: "root",
			text: "The deploy at 14:00 halved the pool size.",
			toolCalls: [],
		});

		// The resumed line joins the follow-up's hover meta (META_ROW.resumed in lib/fold.ts).
		const followUp = page
			.getByTestId("transcript-operator")
			.filter({ hasText: "Why did the pool saturate at 14:02?" })
			.last();
		await followUp.hover();
		await expect(followUp.getByTestId("message-meta")).toBeVisible();
		await expect(followUp.getByTestId("message-meta")).toContainText(
			"Resumed in the same session, code at 1a2b3c4",
		);
		await expect(
			page
				.getByTestId("transcript-divider")
				.filter({ hasText: "Resumed in the same session" }),
		).toHaveCount(0);
		await expect(
			page
				.getByTestId("transcript")
				.getByText("The deploy at 14:00 halved the pool size."),
		).toBeVisible();

		status = "completed";
		await page.evaluate(() =>
			window.__liveStream.deliver(JSON.stringify({ type: "done" })),
		);

		await expect(original).toBeVisible();
	});
});
