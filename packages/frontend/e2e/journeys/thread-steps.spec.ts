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
	await page.getByRole("menuitem", { name: "Files", exact: true }).click();
	await expect(sheet).toBeVisible();
	return { sheet, more };
}
test("Escape dismisses the sheet and returns to Thread actions", async ({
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
test("phone Details warns when tools did not reach the model", async ({
	page,
}) => {
	// The box has no such row yet, and this one must not merge without it.
	test.skip(true, "the tools warning comes with the details box");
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

test("Session keeps the disconnected warning outside the summary's transcript page", async ({
	page,
}) => {
	// The box has no such row yet, and this one must not merge without it.
	test.skip(true, "the tools warning comes with the details box");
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
