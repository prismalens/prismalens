// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:thread

import { expect } from "@playwright/test";
import type { CanonicalEvent } from "@prismalens/wire";
import { threadPath } from "@prismalens/wire/thread-paths";
import { promptsSince } from "../steps/agent-prompts";
import { test } from "../steps/fixtures";
import { visit } from "../steps/product";
import {
	deliverLive,
	eventFactory,
	hideQueryDevtools,
	installStreamDouble,
	RUN_ID,
	serveChat,
	THREAD_ID,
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
			(url) => url.pathname === `/api${threadPath(THREAD_ID)}/messages`,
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

		await page.goto(`/threads/${THREAD_ID}`);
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
		await deliverLive(page, THREAD_ID, resumed);
		await deliverLive(page, THREAD_ID, {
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

		// The transcript is windowed: a row out of view may be unmounted, so scroll up to it.
		await page.getByTestId("transcript").hover();
		await expect(async () => {
			await page.mouse.wheel(0, -10_000);
			await expect(original).toBeVisible({ timeout: 1_000 });
		}).toPass();
	});
});

test("a message sent again after its answer was lost reaches the agent once and shows once", async ({
	page,
	agents,
	unique,
}) => {
	agents.install(["claude-agent-acp", "claude"], "claude");
	const start = await page.request.post("/api/threads", {
		data: {
			subject: { kind: "none" },
			text: `Look at the pool ${unique("Start")}`,
			harness: "claude-code",
		},
	});
	expect(start.ok(), await start.text()).toBe(true);
	const { threadId: id } = (await start.json()) as { threadId: string };
	const status = async () => {
		const res = await page.request.get(`/api${threadPath(id)}`);
		return ((await res.json()) as { status: string }).status;
	};
	await expect.poll(status, { timeout: 30_000 }).toBe("completed");

	const text = `Now the replica ${unique("Again")}`;
	const answers: number[] = [];
	await page.route(
		(url) => url.pathname === `/api${threadPath(id)}/messages`,
		async (route) => {
			// A refetched request drops the header that says it came from this page.
			const headers = {
				...route.request().headers(),
				"sec-fetch-site": "same-origin",
			};
			const res = await route.fetch({ headers });
			answers.push(res.status());
			if (answers.length === 1) await route.abort("connectionreset");
			else await route.fulfill({ response: res });
		},
	);
	await visit(page, `/threads/${id}`);
	const input = page.getByTestId("composer-input");
	await expect(input).toBeVisible();
	await input.fill(text);
	const since = Date.now();
	await input.press("Enter");
	await expect(
		page.getByRole("alert").getByText("Unable to connect to API server"),
	).toBeVisible();
	await expect(input).toContainText(text);
	await expect.poll(() => promptsSince(since).length).toBe(1);

	await input.press("Enter");
	await expect(input).toBeEmpty();
	await expect.poll(status, { timeout: 30_000 }).toBe("completed");

	expect(answers).toEqual([202, 202]);
	await expect(
		page.getByTestId("transcript-operator").filter({ hasText: text }),
	).toHaveCount(1);
	expect(promptsSince(since).filter((p) => p.includes(text))).toHaveLength(1);
});
