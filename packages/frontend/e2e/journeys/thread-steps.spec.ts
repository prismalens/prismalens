// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:thread/panel

import { expect, type Page } from "@playwright/test";
import type { CanonicalEvent } from "@prismalens/contracts";
import { threadPath } from "@prismalens/contracts/thread-paths";
import { test } from "../steps/fixtures";
import { sidewaysFaults } from "../steps/product";
import {
	hideQueryDevtools,
	INVESTIGATION_ID,
	RUN_ID,
	serveChat,
	serveThreadWindow,
} from "./live-stream-fixtures";
import { openFromList } from "./panel-tabs";

const url = threadPath(INVESTIGATION_ID);
function makeToolStepEvents(count: number, prose = true): CanonicalEvent[] {
	const events: CanonicalEvent[] = [];
	const base = (seq: number) => ({
		runId: RUN_ID,
		branchId: "main",
		path: [] as string[],
		seq,
		ts: new Date(1700000000000 + seq * 1000).toISOString(),
	});

	for (let i = 1; i <= count; i++) {
		const callId = `call-tool-${i}`;
		const isFile = i % 2 === 0;
		const isFailed = i === 3;
		events.push({
			kind: "agent_step",
			...base(i * 2 - 1),
			label: "agent",
			text: prose ? `Step ${i} text` : "",
			toolCalls: [
				{
					toolCallId: callId,
					name: isFile ? "read_file" : "bash",
					args: isFile
						? { path: `repo/file-${i}.txt` }
						: { command: `cmd-${i}` },
				},
			],
		});
		events.push({
			kind: "tool_result",
			...base(i * 2),
			label: null,
			result: {
				toolCallId: callId,
				name: isFile ? "read_file" : "bash",
				toolCategory: isFile ? "file" : "logs",
				ok: !isFailed,
				source: isFile ? `read_file(repo/file-${i}.txt)` : `cmd-${i}`,
				preview: `preview output for call ${i}`,
				error: isFailed ? "command failed" : undefined,
			},
		});
	}
	return events;
}
test.beforeEach(async ({ page }) => {
	await hideQueryDevtools(page);
	await page.addInitScript(() =>
		localStorage.setItem("pl.transcriptView", "full"),
	);
});

for (const n of [1, 2]) {
	test(`a link to the tool result opens and highlights step ${n}`, async ({
		page,
	}) => {
		await serveChat(page, makeToolStepEvents(3));
		await page.goto(`${url}#item-${2 * n}`);
		const step = page.locator(`#step-${n}`);
		await expect(step).toBeVisible();
		await expect(step).toHaveAttribute("data-highlight", "");
		await expect(step.getByTestId("step-body")).toBeVisible();
	});
}

async function openSheet(page: Page) {
	await page.setViewportSize({ width: 390, height: 844 });
	await serveChat(page, makeToolStepEvents(4));
	await page.goto(url);
	const more = page.getByRole("button", { name: "Thread actions" });
	await expect(more).toBeVisible();
	const sheet = page.getByRole("dialog", { name: "Thread panel" });
	await expect(sheet).toBeHidden();
	await more.click();
	await page.getByRole("menuitem", { name: "Details", exact: true }).click();
	await expect(sheet).toBeVisible();
	return { sheet, more };
}
test("Escape dismisses Details and returns to Thread actions", async ({
	page,
}) => {
	const { sheet, more } = await openSheet(page);
	await page.getByTestId("thread-panel-close").focus();
	await page.keyboard.press("Shift+Tab");
	await expect(sheet.locator(":focus")).toHaveCount(1);
	// Shift+Tab opens a keyboard hint, which owns Escape until its trigger blurs.
	await sheet.focus();
	await expect(page.getByTestId("hint")).toBeHidden();
	await page.keyboard.press("Escape");
	await expect(sheet).toBeHidden();
	await expect(more).toBeFocused();
});
test("the sideways guard sees a spill inside the thread sheet", async ({
	page,
}) => {
	const { sheet } = await openSheet(page);
	expect(await sidewaysFaults(page)).toEqual([]);
	await sheet
		.getByTestId("thread-panel")
		.evaluate((h) => h.style.setProperty("min-width", "600px"));
	expect((await sidewaysFaults(page)).join(" | ")).toMatch(
		/spans \d+ to \d+ of 390/,
	);
});
test("a step closes the sheet and focuses its transcript entry", async ({
	page,
}) => {
	const { sheet } = await openSheet(page);
	const row = sheet.locator("#steps-row-1");
	await expect(row).toBeVisible();
	await row.click();
	await expect(sheet).toBeHidden();
	const step = page.locator("#step-1");
	await expect(step).toBeInViewport();
	await expect(step.getByTestId("step-toggle")).toBeFocused();
	await expect(step).toHaveAttribute("data-highlight", "");
	await expect(step.getByTestId("step-body")).toBeVisible();
});
test("Steps filters by command, file and failure and opens the selected step", async ({
	page,
}) => {
	await serveChat(page, makeToolStepEvents(4));
	await page.goto(url);
	const toggle = page.getByTestId("panel-toggle");
	await expect(toggle).toBeVisible();
	await toggle.click();
	await openFromList(page, "details");
	const allFilter = page.getByTestId("steps-filter-all");
	const cmdFilter = page.getByTestId("steps-filter-command");
	const fileFilter = page.getByTestId("steps-filter-file");
	const failedFilter = page.getByTestId("steps-filter-failed");

	await expect(allFilter).toHaveAttribute("aria-pressed", "true");
	await expect(page.getByTestId("steps-row")).toHaveCount(4);

	await cmdFilter.click();
	await expect(cmdFilter).toHaveAttribute("aria-pressed", "true");
	await expect(allFilter).toHaveAttribute("aria-pressed", "false");
	// tool-1 and tool-3 are bash (cmd)
	await expect(page.getByTestId("steps-row")).toHaveCount(2);

	await fileFilter.click();
	await expect(fileFilter).toHaveAttribute("aria-pressed", "true");
	// tool-2 and tool-4 are read_file
	await expect(page.getByTestId("steps-row")).toHaveCount(2);

	await failedFilter.click();
	await expect(failedFilter).toHaveAttribute("aria-pressed", "true");
	// tool-3 is failed
	await expect(page.getByTestId("steps-row")).toHaveCount(1);

	// Jumping from steps-row
	await allFilter.click();
	const row2 = page.locator('[data-testid="steps-row"][data-step="2"]');
	await row2.click();

	const step2 = page.locator('[data-testid="step"][data-step="2"]');
	await expect(step2).toHaveAttribute("data-highlight", "");
	await expect(step2.getByTestId("step-body")).toBeVisible();
});
test("jumping to a hidden tool unfolds its group", async ({ page }) => {
	await serveChat(page, makeToolStepEvents(10, false));
	await page.goto(url);

	const unfold = page.getByTestId("steps-unfold");
	await expect(unfold.first()).toBeVisible({ timeout: 15_000 });

	const step6 = page.locator('[data-testid="step"][data-step="6"]');
	await expect(step6).toBeHidden();
	await page.getByTestId("panel-toggle").click();
	await openFromList(page, "details");
	await page.locator("#steps-row-6").click();
	await expect(unfold).toHaveCount(0);
	await expect(step6).toBeVisible();
	await expect(step6).toHaveAttribute("data-highlight", "");
	await expect(step6.getByTestId("step-body")).toBeVisible();
});

test("phone Details warns when tools did not reach the model", async ({
	page,
}) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await serveChat(page, [
		{
			kind: "harness_tools",
			runId: RUN_ID,
			branchId: "main",
			path: [],
			seq: 1,
			ts: new Date().toISOString(),
			server: "prismalens",
			turn: "first",
			connected: false,
			calls: [],
		},
	]);
	await page.goto(`${url}?panel=thread`);
	const tools = page.getByTestId("session-row-tools");
	await expect(tools).toBeVisible();
	await expect(tools).toHaveClass(/text-warn/);
	await expect(tools).toHaveText("Did not reach the model");
});

test("the second pending command in one event opens its own transcript step", async ({
	page,
}) => {
	await page.setViewportSize({ width: 390, height: 844 });
	const [event] = makeToolStepEvents(1);
	if (event?.kind !== "agent_step") throw new Error("Missing command");
	event.toolCalls.push({
		toolCallId: "second",
		name: "bash",
		args: { command: "second" },
	});
	await serveChat(page, [event], () => ({ status: "running" }));
	await page.goto(url + "?panel=thread");
	await page.locator("#steps-row-2").click();
	const step = page.locator("#step-2");
	await expect(step).toHaveAttribute("data-highlight", "");
	await expect(step.getByTestId("step-toggle")).toBeFocused();
	await expect(step.getByTestId("step-body")).toBeVisible();
});

test("Session keeps the disconnected warning outside the summary's transcript page", async ({
	page,
}) => {
	await serveChat(page);
	await serveThreadWindow(page, INVESTIGATION_ID, () => makeToolStepEvents(2), {
		first: false,
	});
	await page.goto(url + "?panel=thread#item-2");
	await expect(page.locator("#step-1")).toBeVisible();
	await expect(page.getByTestId("session-row-tools")).toHaveText(
		"Did not reach the model",
	);
});
