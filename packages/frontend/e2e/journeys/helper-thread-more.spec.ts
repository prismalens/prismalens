// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:thread

import { expect, type Page } from "@playwright/test";
import { type CanonicalEvent, HARNESS_DATA_NOTE } from "@prismalens/contracts";
import { threadPath } from "@prismalens/contracts/thread-paths";
import { test } from "../steps/fixtures";
import { emptySchedules, hostSecret } from "./helper-fixture";
import { hideQueryDevtools } from "./live-stream-fixtures";

const THREAD_ID = "f5555555-5555-4555-8555-555555555555";

async function emptyServices(page: Page): Promise<void> {
	await page.route("**/api/services/teams*", (route) =>
		route.fulfill({
			status: 200,
			contentType: "application/json",
			body: JSON.stringify({ teams: [] }),
		}),
	);
	await page.route("**/api/services?*", (route) =>
		route.fulfill({
			status: 200,
			contentType: "application/json",
			body: JSON.stringify({ data: [], total: 0 }),
		}),
	);
}

async function captureStart(
	page: Page,
	threadId = THREAD_ID,
): Promise<{ body: () => string | null }> {
	let sent: string | null = null;
	await page.route(
		(url) => url.pathname === "/api/threads",
		async (route) => {
			if (route.request().method() !== "POST") return route.fallback();
			sent = route.request().postData();
			await route.fulfill({
				status: 200,
				contentType: "application/json",
				body: JSON.stringify({
					investigationId: threadId,
					jobId: "job-1",
					queued: true,
				}),
			});
		},
	);
	return { body: () => sent };
}

async function serveThread(
	page: Page,
	threadId: string,
	events: CanonicalEvent[],
	overrides: Record<string, unknown> = {},
): Promise<void> {
	const row = {
		id: threadId,
		incidentId: null,
		serviceId: null,
		scheduleId: null,
		repositoryId: null,
		subject: "none",
		status: "completed",
		kind: "chat",
		title: "Helper thread",
		accessLevel: null,
		harness: null,
		model: null,
		effort: null,
		hasReport: false,
		startedAt: new Date().toISOString(),
		completedAt: new Date().toISOString(),
		summary: null,
		rootCause: null,
		rootCauseCategory: null,
		report: null,
		error: null,
		liveTurn: null,
		workspace: null,
		resumable: true,
		resumeBlockedReason: null,
		continuable: false,
		createdAt: new Date().toISOString(),
		updatedAt: new Date().toISOString(),
		...overrides,
	};
	await page.route(
		(url) => url.pathname === `/api${threadPath(threadId)}`,
		(route) =>
			route.fulfill({
				status: 200,
				contentType: "application/json",
				body: JSON.stringify(row),
			}),
	);
	await page.route(
		(url) => url.pathname === `/api${threadPath(threadId)}/status`,
		(route) =>
			route.fulfill({
				status: 200,
				contentType: "application/json",
				body: JSON.stringify({ investigation: row, job: null }),
			}),
	);
	await page.route(
		(url) => url.pathname === `/api${threadPath(threadId)}/events`,
		(route) =>
			route.fulfill({
				status: 200,
				contentType: "application/json",
				body: JSON.stringify({ events, nextCursor: null }),
			}),
	);
	await page.route(
		(url) => url.pathname === `/api${threadPath(threadId)}/window`,
		(route) =>
			route.fulfill({
				status: 200,
				contentType: "application/json",
				body: JSON.stringify({
					gen: 1,
					revision: 1,
					index: {
						gen: 1,
						revision: 1,
						total: events.length,
						lost: 0,
						turns: [],
						entries: [],
					},
					page: {
						gen: 1,
						revision: 1,
						lo: events.length ? "ev-1" : null,
						hi: events.length ? `ev-${events.length}` : null,
						hasBefore: false,
						hasAfter: false,
						items: events.map((e, i) => ({
							key: `ev-${i + 1}`,
							ordinal: i + 1,
							event: e,
						})),
						context: {
							stepsBefore: 0,
							endsBefore: 0,
							operatorsBefore: 0,
							agentBefore: false,
						},
						folded: [],
						target: null,
					},
					state: {
						openAsks: [],
						queue: [],
						hypotheses: [],
					},
					landing: null,
				}),
			}),
	);
}

test.describe("helper threads more journeys (#1020)", () => {
	test.beforeEach(async ({ page }) => {
		await hideQueryDevtools(page);
	});

	test("1a. a helper thread can be started from the empty Services page", async ({
		page,
	}) => {
		await emptyServices(page);
		const start = await captureStart(page);
		await page.goto("/services");
		const helper = page.getByTestId("helper-thread");
		await expect(helper).toHaveAttribute("data-place", "services", {
			timeout: 20_000,
		});
		const input = helper.getByTestId("composer-input");
		await expect(input).toHaveAttribute(
			"aria-label",
			"Ask how to add a service",
		);
		await input.fill("How do I add a service?");
		await input.press("Enter");
		await expect(page).toHaveURL(new RegExp(`/threads/${THREAD_ID}`));
		const body = start.body() ?? "";
		expect(JSON.parse(body)).toMatchObject({
			subject: { kind: "none" },
			text: "How do I add a service?",
			place: "services",
		});
	});

	test("1b. with no schedules the host starts from a template, and another device can start a helper thread", async ({
		page,
	}) => {
		await emptySchedules(page, true);
		await page.goto("/settings?tab=triggers");
		await expect(page.getByTestId("schedules-empty")).toBeVisible({
			timeout: 20_000,
		});
		await expect(
			page.getByRole("list", { name: "Templates" }).getByRole("listitem"),
		).not.toHaveCount(0);
		await expect(page.getByTestId("helper-thread")).toHaveCount(0);

		await page.unrouteAll({ behavior: "wait" });
		await emptySchedules(page, false);
		const start = await captureStart(page);
		await page.reload();
		await expect(page.getByTestId("schedules-empty")).toBeVisible({
			timeout: 20_000,
		});
		const helper = page.getByTestId("helper-thread");
		await expect(helper).toHaveAttribute("data-place", "schedules", {
			timeout: 20_000,
		});
		const input = helper.getByTestId("composer-input");
		await expect(input).toHaveAttribute("aria-label", "Ask how schedules work");
		await input.fill("How do schedules work?");
		await input.press("Enter");
		await expect(page).toHaveURL(new RegExp(`/threads/${THREAD_ID}`));
		const body = start.body() ?? "";
		expect(JSON.parse(body)).toMatchObject({
			subject: { kind: "none" },
			text: "How do schedules work?",
			place: "schedules",
		});
	});

	test("1c. a helper thread can be started from the empty schedules page with a prompt", async ({
		page,
	}) => {
		await emptySchedules(page, false);
		const start = await captureStart(page);
		await page.goto("/settings?tab=triggers");
		const helper = page.getByTestId("helper-thread");
		await expect(helper).toHaveAttribute("data-place", "schedules", {
			timeout: 20_000,
		});
		const input = helper.getByTestId("composer-input");
		await expect(input).toHaveAttribute("aria-label", "Ask how schedules work");
		await input.fill("Which machine runs a schedule?");
		await input.press("Enter");
		await expect(page).toHaveURL(new RegExp(`/threads/${THREAD_ID}`));
		const body = start.body() ?? "";
		expect(JSON.parse(body)).toMatchObject({
			subject: { kind: "none" },
			text: "Which machine runs a schedule?",
			place: "schedules",
		});
	});

	test("2. the helper's first reply to 'hi' is a plain answer with no tool step before it", async ({
		page,
	}) => {
		const replyText =
			"Hello! PrismaLens is ready to assist you. What would you like help with?";
		const events: CanonicalEvent[] = [
			{
				kind: "operator_message",
				runId: THREAD_ID,
				branchId: "main",
				path: [],
				seq: 0,
				ts: new Date().toISOString(),
				text: "hi",
				mode: "queue",
				delivered: true,
			},
			{
				kind: "agent_step",
				runId: THREAD_ID,
				branchId: "main",
				path: [],
				seq: 1,
				ts: new Date().toISOString(),
				label: "answer",
				text: replyText,
				toolCalls: [],
			},
		];
		await emptySchedules(page, false);
		await captureStart(page);
		await serveThread(page, THREAD_ID, events, { title: "hi" });

		await page.goto("/settings?tab=triggers");
		const helper = page.getByTestId("helper-thread");
		const input = helper.getByTestId("composer-input");
		await input.fill("hi");
		await input.press("Enter");

		await expect(page).toHaveURL(new RegExp(`/threads/${THREAD_ID}`));
		const prose = page.getByTestId("transcript-prose");
		await expect(prose).toBeVisible();
		await expect(prose).toContainText(replyText);
		await expect(page.getByTestId("transcript-tools")).toHaveCount(0);
		await expect(page.getByTestId("step")).toHaveCount(0);
	});

	test("3. the helper and its thread never render the host secret", async ({
		page,
	}) => {
		const token = hostSecret();
		expect(token.length).toBeGreaterThan(8);

		await emptySchedules(page, false);
		await captureStart(page);
		const events: CanonicalEvent[] = [
			{
				kind: "operator_message",
				runId: THREAD_ID,
				branchId: "main",
				path: [],
				seq: 0,
				ts: new Date().toISOString(),
				text: "How do I add a schedule?",
				mode: "queue",
				delivered: true,
			},
			{
				kind: "agent_step",
				runId: THREAD_ID,
				branchId: "main",
				path: [],
				seq: 1,
				ts: new Date().toISOString(),
				label: "answer",
				text: "Choose New schedule on the host.",
				toolCalls: [],
			},
		];
		await serveThread(page, THREAD_ID, events);

		await page.goto("/settings?tab=triggers");
		const helper = page.getByTestId("helper-thread");
		await expect(helper).toBeVisible();
		const helperHtml = await helper.evaluate((el) => el.outerHTML);
		expect(helperHtml).not.toContain(token);

		// Navigate into the helper thread
		const input = helper.getByTestId("composer-input");
		await input.fill("How do I add a schedule?");
		await input.press("Enter");
		await expect(page).toHaveURL(new RegExp(`/threads/${THREAD_ID}`));

		// The host secret never appears anywhere in the helper thread's page DOM (text, attributes, hidden nodes)
		const threadPageHtml = await page.evaluate(
			() => document.documentElement.outerHTML,
		);
		expect(threadPageHtml).not.toContain(token);
		expect(await page.content()).not.toContain(token);
	});

	test("4. the 'PrismaLens data' note shows at most once per run in the transcript", async ({
		page,
	}) => {
		const ts = new Date().toISOString();
		const eventsWithMultipleTools: CanonicalEvent[] = [
			{
				kind: "operator_message",
				runId: THREAD_ID,
				branchId: "main",
				path: [],
				seq: 0,
				ts,
				text: "Help me configure alerts and publish a runbook",
				mode: "queue",
				delivered: true,
			},
			{
				kind: "agent_step",
				runId: THREAD_ID,
				branchId: "main",
				path: [],
				seq: 1,
				ts,
				label: "call",
				text: "I will set thread title and publish the guide.",
				toolCalls: [
					{
						toolCallId: "call-step-1",
						name: "mcp__prismalens-1__thread_title",
						args: { title: "Alert setup helper" },
					},
					{
						toolCallId: "call-step-2",
						name: "mcp__prismalens-1__artifact_publish",
						args: { path: "guide.md" },
					},
				],
			},
			{
				kind: "harness_tool_call",
				runId: THREAD_ID,
				branchId: "main",
				path: [],
				seq: 2,
				ts,
				label: null,
				server: "prismalens-1",
				name: "pl_thread_title",
				at: ts,
				turn: "first",
				output: `${HARNESS_DATA_NOTE}\n{"title":"Alert setup helper"}`,
			},
			{
				kind: "harness_tool_call",
				runId: THREAD_ID,
				branchId: "main",
				path: [],
				seq: 3,
				ts,
				label: null,
				server: "prismalens-1",
				name: "pl_artifact_publish",
				at: ts,
				turn: "first",
				output: `${HARNESS_DATA_NOTE}\nPublished guide.md`,
			},
			{
				kind: "agent_step",
				runId: THREAD_ID,
				branchId: "main",
				path: [],
				seq: 4,
				ts,
				label: "answer",
				text: "Done. Both tools completed.",
				toolCalls: [],
			},
		];

		await serveThread(page, THREAD_ID, eventsWithMultipleTools);
		await page.goto(`/threads/${THREAD_ID}`);

		// A finished turn's steps fold behind Worked for ...; open the fold to inspect steps
		const turnFold = page.getByTestId("turn-fold");
		await expect(turnFold).toBeVisible({ timeout: 20_000 });
		await turnFold.click();

		const toolsExpand = page.getByTestId("tools-expand");
		if (await toolsExpand.isVisible().catch(() => false)) {
			await toolsExpand.click();
		}

		// Steps render for the tools
		await expect(page.getByTestId("step")).toHaveCount(2, {
			timeout: 20_000,
		});

		// The "PrismaLens data" note shows at most once per run in the transcript
		const notes = page.getByTestId("step-data-note");
		await expect(notes).toHaveCount(1);
		await expect(notes.first()).toContainText("PrismaLens data.");
	});
});
