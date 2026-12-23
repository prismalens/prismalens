// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:thread

import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { threadPath } from "@prismalens/contracts/thread-paths";
import { test } from "../steps/fixtures";
import { startChat, visit, waitFor } from "../steps/product";

/**
 * #1334 L8 on the real stack with the fake agent: continue a sub-agent as a thread.
 */
const TASK = "Trace why the PL-TASK connection pool drains";
const STEP = "PL-STEP: the pool config caps at ten";
const CALL = "grep -n PL-CALL pool.ts";
const RESULT = "PL-RESULT: a leaked transaction holds them";

const workspaceDir = () => process.env.PRISMALENS_E2E_WORKSPACE_DIR as string;

interface Thread {
	id: string;
	status: string;
	title: string | null;
	harness: string | null;
	workspace: { cwd: string } | null;
}

async function get<T>(page: Page, path: string): Promise<T> {
	const res = await page.request.get(`/api${path}`);
	expect(res.status(), `${path}: ${await res.text()}`).toBe(200);
	return (await res.json()) as T;
}

const thread = (page: Page, id: string) => get<Thread>(page, threadPath(id));

const done = (page: Page, id: string) =>
	waitFor(
		async () => {
			const t = await thread(page, id);
			return ["pending", "running"].includes(t.status) ? undefined : t;
		},
		`thread ${id} to end`,
		60_000,
	);

/** The first prompt the fake agent got that carries `text`, the thread namer's aside. */
function promptWith(text: string): string | undefined {
	const log = join(workspaceDir(), "fake-agent-state", "prompts.jsonl");
	if (!existsSync(log)) return undefined;
	for (const line of readFileSync(log, "utf8").split("\n").filter(Boolean)) {
		const got = (JSON.parse(line) as { prompt: { text?: string }[] }).prompt
			.map((b) => b.text ?? "")
			.join("");
		if (got.includes(text) && !got.startsWith("You name threads.")) return got;
	}
}

// A missing control fails in seconds, not at the test's own timeout.
test.use({ actionTimeout: 30_000 });

interface Shape {
	name: string;
	session: string;
	live?: boolean;
	capped?: boolean;
	carries: string[];
	says?: RegExp;
}

const SHAPES: Shape[] = [
	{
		name: "completed with a result",
		session: "promote-sub-done",
		carries: [TASK, STEP, CALL, RESULT],
	},
	{
		name: "completed without a result",
		session: "promote-sub-bare",
		carries: [TASK, STEP, CALL],
		says: /not captured/i,
	},
	{
		name: "still running",
		session: "promote-sub-live",
		live: true,
		carries: [TASK, STEP, CALL],
		says: /still running/i,
	},
	{
		name: "capped, its record cut",
		session: "promote-sub-capped",
		capped: true,
		// STEP opens the 200 KB of words, which the seed's budget drops whole.
		carries: [TASK, CALL, RESULT],
		says: /Its record was cut/,
	},
];

test.describe("promote: Continue as thread from a sub-agent (#1334)", () => {
	for (const shape of SHAPES)
		test(`Continue as thread on a sub-agent ${shape.name} opens a new thread seeded with its record, the parent unchanged`, async ({
			page,
		}) => {
			await visit(page, "/");
			const source = await startChat(
				page,
				`Trace the pool fake-session:${shape.session}`,
				"claude-code",
			);
			if (!shape.live) await done(page, source);
			await visit(page, `/threads/${source}`);
			// An ended turn folds its sub-agent under "Worked"; a live one stays open.
			if (!shape.live) await page.getByTestId("turn-fold").click();
			await page.getByTestId("subagent-open").click();
			const pane = page.getByTestId("subagent-pane");
			await expect(pane).toContainText(STEP);
			if (shape.capped)
				await expect(pane.getByTestId("subagent-capped")).toBeVisible();

			const before = await thread(page, source);
			expect(before.status).toBe(shape.live ? "running" : "completed");
			const events = () =>
				get<unknown>(page, `${threadPath(source)}/events`).then((e) =>
					JSON.stringify(e),
				);
			const eventsBefore = await events();

			await pane.getByTestId("subagent-continue").click();
			const dialog = page.getByTestId("continue-subagent-dialog");
			const text = `Carry on PL-NEXT-${randomUUID()}`;
			await dialog.getByRole("textbox", { name: "First message" }).fill(text);
			await dialog.getByRole("button", { name: "Continue as thread" }).click();

			await expect(page).not.toHaveURL(new RegExp(source));
			await expect(page).toHaveURL(/\/threads\/[0-9a-f-]{36}/);
			const made = new URL(page.url()).pathname.split("/")[2] as string;
			await expect(page.getByTestId("thread-page")).toContainText(text);
			expect((await thread(page, made)).harness).toBe("claude-code");
			expect(before.harness).toBe("claude-code");

			const prompt = await waitFor(
				async () => promptWith(text),
				"the new thread's agent to get its prompt",
				60_000,
			);
			for (const carried of shape.carries) expect(prompt).toContain(carried);
			if (shape.says) expect(prompt).toMatch(shape.says);
			if (!shape.carries.includes(RESULT)) expect(prompt).not.toContain(RESULT);
			if (!shape.capped) expect(prompt).not.toContain("Its record was cut");
			expect(before.workspace?.cwd).toBeTruthy();
			expect(prompt).toContain(before.workspace?.cwd as string);

			await done(page, made);
			const after = await thread(page, source);
			expect([after.status, after.title, after.harness]).toEqual([
				before.status,
				before.title,
				before.harness,
			]);
			expect(await events()).toBe(eventsBefore);
		});
});
