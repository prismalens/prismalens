// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:thread

import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Locator, type Page } from "@playwright/test";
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
	acpSessionId: string | null;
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

/** The first prompt the fake agent got that carries every one of `texts`, the thread namer's aside. */
function promptWith(...texts: string[]): string | undefined {
	const log = join(workspaceDir(), "fake-agent-state", "prompts.jsonl");
	if (!existsSync(log)) return undefined;
	for (const line of readFileSync(log, "utf8").split("\n").filter(Boolean)) {
		const got = (JSON.parse(line) as { prompt: { text?: string }[] }).prompt
			.map((b) => b.text ?? "")
			.join("");
		if (
			texts.every((t) => got.includes(t)) &&
			!got.startsWith("You name threads.")
		)
			return got;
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

/** A thread whose sub-agent has said its step, with the pane open on it. */
async function openSubagent(page: Page, shape: Shape) {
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
	return { source, pane };
}

/** Clicks Continue as thread and waits for the new thread's page. */
async function continued(page: Page, source: string, pane: Locator) {
	await pane.getByTestId("subagent-continue").click();
	await expect(page).toHaveURL(
		new RegExp(`/threads/(?!${source})[0-9a-f-]{36}`),
	);
	await expect(page.getByTestId("continue-subagent-dialog")).toHaveCount(0);
	return new URL(page.url()).pathname.split("/")[2] as string;
}

/** Opens the turn's "Worked" fold if it has one and it is closed. */
async function unfold(page: Page) {
	const fold = page.locator('[data-testid="turn-fold"][aria-expanded="false"]');
	if (await fold.count()) await fold.first().click();
}

test.describe("promote: Continue as thread from a sub-agent (#1334)", () => {
	for (const shape of SHAPES)
		test(`Continue as thread on a sub-agent ${shape.name} opens an idle thread showing its record, and the first message carries it, the parent unchanged`, async ({
			page,
		}) => {
			const { source, pane } = await openSubagent(page, shape);
			const before = await thread(page, source);
			expect(before.status).toBe(shape.live ? "running" : "completed");
			const events = () =>
				get<unknown>(page, `${threadPath(source)}/events`).then((e) =>
					JSON.stringify(e),
				);
			const eventsBefore = await events();

			const made = await continued(page, source, pane);

			const shown = page.getByTestId("thread-page");
			await expect(shown).toContainText(TASK);
			const input = page.getByTestId("composer-input");
			await expect(input).toHaveText("");
			await expect(input).toBeFocused();
			await expect(shown).not.toContainText(/\d+ new since/);
			await unfold(page);
			await expect(shown).toContainText(STEP);
			// The capped record's long words push its result past the rows the list draws.
			if (shape.capped)
				await page
					.getByTestId("transcript-scroller")
					.evaluate((el) => el.scrollTo(0, el.scrollHeight));
			if (shape.carries.includes(RESULT))
				await expect(shown).toContainText(RESULT);
			else await expect(shown).not.toContainText(RESULT);
			const idle = await thread(page, made);
			expect([idle.status, idle.harness, idle.acpSessionId]).toEqual([
				"completed",
				"claude-code",
				null,
			]);
			expect(before.workspace?.cwd).toBeTruthy();
			const cwd = before.workspace?.cwd as string;
			expect(promptWith(cwd, CALL)).toBeUndefined();
			const untouched = async () => {
				const after = await thread(page, source);
				expect([after.status, after.title, after.harness]).toEqual([
					before.status,
					before.title,
					before.harness,
				]);
				expect(await events()).toBe(eventsBefore);
			};
			await untouched();

			// Names its own script: the prompt also quotes the source's title, script and all.
			const text = `Carry on PL-NEXT-${randomUUID()} fake-session:success`;
			await input.fill(text);
			await input.press("Enter");
			await expect(shown).toContainText(text);

			const prompt = await waitFor(
				async () => promptWith(text),
				"the new thread's agent to get its prompt",
				60_000,
			);
			for (const carried of shape.carries) expect(prompt).toContain(carried);
			if (shape.says) expect(prompt).toMatch(shape.says);
			if (!shape.carries.includes(RESULT)) expect(prompt).not.toContain(RESULT);
			if (!shape.capped) expect(prompt).not.toContain("Its record was cut");
			expect(prompt).toContain(cwd);

			await done(page, made);
			await untouched();
		});

	test("Before any message, selecting the sub-agent's answer offers Quote, Ask in a new thread, Quote in another thread and Ask aside, and the sent message carries the quote", async ({
		page,
	}) => {
		const { source, pane } = await openSubagent(page, SHAPES[0] as Shape);
		const made = await continued(page, source, pane);
		const bar = page.getByTestId("quote-popover");
		const input = page.getByTestId("composer-input");
		const chip = page.getByTestId("composer-quote");
		const select = async () => {
			await page
				.getByTestId("transcript-prose")
				.filter({ hasText: RESULT })
				.last()
				.selectText();
			await expect(bar).toBeVisible();
		};

		await select();
		await expect(bar.getByRole("button")).toHaveText([
			"Quote",
			"Ask in a new thread",
			"Quote in another thread",
			"Ask aside",
		]);

		await bar.getByRole("button", { name: "Ask in a new thread" }).click();
		await expect(page).not.toHaveURL(new RegExp(made));
		await expect(chip).toContainText("PL-RESULT");

		await visit(page, `/threads/${made}`);
		await expect(input).toBeFocused();
		await select();
		await bar.getByRole("button", { name: "Quote in another thread" }).click();
		await page
			.getByTestId("quote-in")
			.locator(`[data-testid="quote-in-thread"][data-thread="${source}"]`)
			.click();
		await page.getByTestId("quote-in-open").click();
		await expect(page).toHaveURL(new RegExp(source));
		await expect(chip).toContainText("PL-RESULT");

		await visit(page, `/threads/${made}`);
		await expect(input).toBeFocused();
		await select();
		await bar.getByRole("button", { name: "Ask aside" }).click();
		await expect(input).toContainText("/btw");
		await input.press("ControlOrMeta+a");
		await input.press("Backspace");
		await expect(chip).toHaveCount(0);

		await select();
		await bar.getByRole("button", { name: "Quote", exact: true }).click();
		await expect(chip).toHaveCount(1);
		await expect(chip).toContainText("PL-RESULT");
		expect((await thread(page, made)).acpSessionId).toBeNull();

		const text = `What holds them PL-ASK-${randomUUID()} fake-session:success`;
		await input.press("End");
		await input.pressSequentially(text);
		await input.press("Enter");

		const sent = await waitFor(
			async () => {
				const { events } = await get<{
					events: {
						kind: string;
						text?: string;
						quotes?: { text: string }[];
					}[];
				}>(page, `${threadPath(made)}/events`);
				return events.find(
					(e) => e.kind === "operator_message" && e.text?.includes(text),
				);
			},
			"the sent message in the new thread's record",
			60_000,
		);
		expect(sent.quotes?.map((q) => q.text.includes("PL-RESULT"))).toEqual([
			true,
		]);
		const prompt = await waitFor(
			async () => promptWith(text),
			"the new thread's agent to get its prompt",
			60_000,
		);
		expect(prompt).toContain("PL-RESULT");
		await done(page, made);
	});
});
