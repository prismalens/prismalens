// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:thread

import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, type TestInfo } from "@playwright/test";
import { threadPath } from "@prismalens/wire/thread-paths";
import { loadSession } from "../../../../scripts/fakes/fake-acp-agent.mjs";
import { test } from "../steps/fixtures";
import { visit } from "../steps/product";

/**
 * A first message whose model the agent refuses fails before any prompt goes out: the
 * message stays in the thread, and Retry sends it again with its files.
 */

const BINARIES = ["claude-agent-acp", "claude"];
const ASKED = "claude-opus-5-5";
const NEW = "claude-sonnet-5-5";
const FILE_TEXT = "checkout p99 climbed to 4s at 14:02";

type Agents = { install: (binaries: string[], session: string) => void };
type Thread = { status: string; model: string | null; error: string | null };

/** Every prompt the agent itself got since `since`; the thread namer's own are not turns. */
function promptsSince(since: number): string[] {
	const log = join(
		process.env.PRISMALENS_E2E_WORKSPACE_DIR ?? "",
		"fake-agent-state",
		"prompts.jsonl",
	);
	if (!existsSync(log)) return [];
	return readFileSync(log, "utf8")
		.split("\n")
		.filter(Boolean)
		.map((l) => JSON.parse(l) as { at: number; prompt: { text?: string }[] })
		.filter((l) => l.at >= since)
		.map((l) => l.prompt.map((b) => b.text ?? "").join(""))
		.filter((t) => !t.startsWith("You name threads."));
}

async function thread(page: Page, id: string): Promise<Thread> {
	const res = await page.request.get(`/api${threadPath(id)}`);
	expect(res.ok(), await res.text()).toBe(true);
	return (await res.json()) as Thread;
}

/** Sends a first message with one file to an agent that refuses the chosen model. */
async function refusedThread(
	page: Page,
	agents: Agents,
	testInfo: TestInfo,
	text: string,
): Promise<string> {
	const refusing = testInfo.outputPath("refuses-model.json");
	writeFileSync(
		refusing,
		JSON.stringify({ ...loadSession("claude"), refuseConfig: true }),
	);
	agents.install(BINARIES, refusing);

	const draftKey = randomUUID();
	const upload = await page.request.post(
		`/api/threads/drafts/${draftKey}/attachments`,
		{
			multipart: {
				file: {
					name: "latency.txt",
					mimeType: "text/plain",
					buffer: Buffer.from(FILE_TEXT),
				},
			},
		},
	);
	expect(upload.ok(), await upload.text()).toBe(true);
	const file = (await upload.json()) as { id: string };
	const before = Date.now();
	const res = await page.request.post("/api/threads", {
		data: {
			subject: { kind: "none" },
			text,
			harness: "claude-code",
			model: ASKED,
			attachments: [file.id],
			draftKey,
		},
	});
	expect(res.ok(), await res.text()).toBe(true);
	const { threadId: id } = (await res.json()) as {
		threadId: string;
	};
	await expect
		.poll(async () => (await thread(page, id)).status, { timeout: 30_000 })
		.toBe("failed");
	const failed = await thread(page, id);
	expect(failed.error).toContain(`would not switch to ${ASKED}`);
	expect(promptsSince(before), "no prompt reached the agent").toEqual([]);
	return id;
}

test("A first message the model refused is still in the thread after a reload", async ({
	page,
	agents,
	unique,
}, testInfo) => {
	const text = `Why is checkout slow ${unique("Refused")}`;
	const id = await refusedThread(page, agents, testInfo, text);

	await visit(page, `/threads/${id}`);
	await page.reload();

	const transcript = page.getByRole("log");
	await expect(
		page.getByRole("button", { name: "Send it again" }),
	).toBeVisible();
	await expect(transcript.getByText(text)).toBeVisible();
	// The row that sends it again counts its files and names them on hover.
	await transcript.getByText("Files: 1").locator("..").hover();
	await expect(page.getByRole("tooltip")).toHaveText("latency.txt");
});

test("Retry after a model refusal sends the first message and its file again on the same model", async ({
	page,
	agents,
	unique,
}, testInfo) => {
	const text = `Why is checkout slow ${unique("RetrySame")}`;
	const id = await refusedThread(page, agents, testInfo, text);
	await visit(page, `/threads/${id}`);
	agents.install(BINARIES, "claude");

	const since = Date.now();
	await page.getByRole("button", { name: "Send it again" }).click();
	await expect.poll(() => promptsSince(since).length).toBe(1);

	const [prompt] = promptsSince(since);
	expect(prompt).toContain(text);
	expect(prompt).toContain(FILE_TEXT);
	expect(prompt).not.toContain("Try that again.");
	await expect
		.poll(async () => (await thread(page, id)).status, { timeout: 30_000 })
		.toBe("completed");
	expect((await thread(page, id)).model).toBe(ASKED);
});

test("Retry after a model refusal sends the first message and its file on the newly picked model", async ({
	page,
	agents,
	unique,
}, testInfo) => {
	const text = `Why is checkout slow ${unique("RetryNew")}`;
	const id = await refusedThread(page, agents, testInfo, text);
	agents.install(BINARIES, "claude");
	await visit(page, `/threads/${id}`);

	const picker = page.getByTestId("agent-picker");
	await picker.click();
	await page
		.getByTestId("picker-rail")
		.getByRole("tab", { name: "Claude Code", exact: true })
		.click();
	await page
		.locator(`[data-testid="model-option"][data-value$="claude-code::${NEW}"]`)
		.click();
	await expect(picker).toContainText("Sonnet");
	// A pick leaves the panel open, over the thread.
	await page.keyboard.press("Escape");
	await expect(page.getByTestId("agent-picker-list")).toHaveCount(0);

	const since = Date.now();
	await page.getByRole("button", { name: "Send it again" }).click();
	await expect.poll(() => promptsSince(since).length).toBe(1);

	const [prompt] = promptsSince(since);
	expect(prompt).toContain(text);
	expect(prompt).toContain(FILE_TEXT);
	expect(prompt).not.toContain("Try that again.");
	await expect
		.poll(async () => (await thread(page, id)).status, { timeout: 30_000 })
		.toBe("completed");
	expect((await thread(page, id)).model).toBe(NEW);
});
