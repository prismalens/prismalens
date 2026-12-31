// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { expect } from "@playwright/test";
import { defineChecks, verdict } from "../bar";
import {
	cancelThreads,
	createChatThread,
	tracked,
	waitForAsk,
} from "./help-L4";

/** #1101 category 9, Tool rows. */
export default defineChecks([
	{
		item: "9.1",
		async run({ page, open, sim }) {
			// The standby thread's turn ran an ordinary command and scheduled a wake-up with PrismaLens's own tool.
			await open(sim.thread("host.standby", 0));
			await expect(page.getByTestId("thread-page")).toBeVisible({
				timeout: 45_000,
			});
			const fold = page
				.locator('[data-testid="turn-fold"], [data-testid="turn-fold-remote"]')
				.filter({ has: page.getByTestId("fold-pl") })
				.first();
			await expect(fold).toBeVisible({ timeout: 45_000 });
			const pl =
				(await fold.getByTestId("fold-pl").textContent())
					?.replace(/^\s*·\s*/, "")
					.trim() ?? "";
			const work =
				(await fold.locator("span.truncate").first().textContent())?.trim() ??
				"";

			const fails: string[] = [];
			if (
				!/^Worked\b.*(\b(ran|read|searched|used|edited) \d+|\d+ steps?)/i.test(
					work,
				)
			)
				fails.push(`the ordinary half reads "${work}", with no count of work`);
			if (!/^PrismaLens: [a-z]+ \d+ [a-z-]+/.test(pl))
				fails.push(
					`the PrismaLens half reads "${pl}", with no count of actions`,
				);
			if (work.includes("PrismaLens"))
				fails.push("PrismaLens actions are counted inside the ordinary half");
			if (/\b(ran|read|searched|used) \d+/i.test(pl))
				fails.push("ordinary work is counted inside the PrismaLens half");

			return verdict(
				fails,
				`the turn's line counts ordinary work "${work}" and PrismaLens actions "${pl}" apart`,
			);
		},
	},
	{
		item: "9.3",
		run: tracked(async ({ page, open }, made) => {
			const fails: string[] = [];

			// A thread that ran commands, one of them refused, and is still running.
			const toolsId = await createChatThread(
				page,
				"fake-session:tools test-9-3",
			);
			made.push(toolsId);
			await open(`/threads/${toolsId}`);
			await expect(page.getByTestId("thread-page")).toBeVisible();
			const expandGroup = page.getByTestId("tools-expand").first();
			await expect(expandGroup).toBeVisible({ timeout: 20_000 });
			await expandGroup.click();
			const steps = page.getByTestId("step");
			await expect(steps.first()).toBeVisible();
			const count = await steps.count();
			if (count < 2) fails.push(`only ${count} tool rows to check`);

			// Every row starts collapsed.
			const open0 = await steps
				.getByTestId("step-toggle")
				.evaluateAll(
					(els) =>
						els.filter((e) => e.getAttribute("aria-expanded") === "true")
							.length,
				);
			if (open0 !== 0)
				fails.push(`${open0} of ${count} rows opened by default`);
			if ((await page.getByTestId("step-body").count()) !== 0)
				fails.push("a row body is showing before any click");

			// A finished command opens to its input and its result.
			const done = steps
				.filter({ has: page.getByTestId("step-toggle") })
				.first();
			await done.getByTestId("step-toggle").click();
			const body = done.getByTestId("step-body");
			await expect(body).toBeVisible();
			const input =
				(
					await body.getByTestId("step-command").first().textContent()
				)?.trim() ?? "";
			const output =
				(await body.getByTestId("step-output").first().textContent())?.trim() ??
				"";
			if (!input) fails.push("the opened row shows no input");
			if (!output) fails.push("the opened row shows no result");

			// A failed row says why in its own line, before it is opened.
			const failedRow = steps.filter({
				has: page.locator('[data-testid="step-verb"]', { hasText: "Failed" }),
			});
			await expect(failedRow).toHaveCount(1);
			const inLine =
				(await failedRow.first().getByTestId("step-why").count()) > 0
					? ((
							await failedRow.first().getByTestId("step-why").textContent()
						)?.trim() ?? "")
					: "";
			await failedRow.first().getByTestId("step-toggle").click();
			const opened =
				(
					await failedRow
						.first()
						.getByTestId("step-output")
						.first()
						.textContent()
				)?.trim() ?? "";
			if (!inLine)
				fails.push(
					`the failed row's line gives no reason; it appears only once opened: "${opened}"`,
				);
			const whyText = inLine || opened;

			// Leave no running turn behind.
			await page.getByTestId("composer-input").focus();
			await page.keyboard.press("Escape");

			// A running row says what it is doing: a write waiting on approval.
			const askId = await createChatThread(
				page,
				"fake-session:ask test-9-3r",
				"supervised",
			);
			made.push(askId);
			await waitForAsk(page, askId);
			await open(`/threads/${askId}`);
			const waiting = page.getByTestId("transcript-ask-ref");
			await expect(waiting).toBeVisible({ timeout: 20_000 });
			const doing = (await waiting.textContent())?.trim() ?? "";
			if (!doing.startsWith("Asked for approval"))
				fails.push(`the waiting row reads "${doing}", not what it waits on`);

			return verdict(
				fails,
				`${count} rows collapsed by default; an opened row showed input "${input.slice(0, 40)}" and a result; the failed row says "${whyText.slice(0, 80)}"; the waiting row reads "${doing.slice(0, 60)}"`,
			);
		}),
	},
	{
		item: "9.4",
		async run({ page, open, sim }) {
			await open(sim.thread("huge.diff", 1));
			await expect(page.getByTestId("thread-page")).toBeVisible();

			// The Standard view holds a finished turn's card inside its "Worked for" line.
			const turn = page.getByTestId("turn-fold").first();
			await expect(turn).toBeVisible({ timeout: 45_000 });
			if ((await turn.getAttribute("aria-expanded")) === "false")
				await turn.click();
			const card = page.getByTestId("turn-changes").first();
			await expect(card).toBeVisible({ timeout: 15_000 });
			const label =
				(await card.getByTestId("turn-changes-toggle").textContent())?.trim() ??
				"";
			const numbers = card.getByTestId("turn-changes-open");
			const stats =
				(await numbers.textContent())?.replace(/\s+/g, " ").trim() ?? "";

			const fails: string[] = [];
			if (!/^Changed \d+ files?$/.test(label))
				fails.push(`the card's label was "${label}", not "Changed N files"`);
			if (!/^\+\d+ −\d+$/.test(stats))
				fails.push(`the card's numbers were "${stats}", not "+a −b"`);

			await numbers.click();
			await expect(page.getByTestId("diff-surface")).toBeVisible({
				timeout: 10_000,
			});

			return verdict(
				fails,
				`the turn ended with "${label} ${stats}"; the numbers opened the diff`,
			);
		},
	},
	{
		item: "9.5",
		run: tracked(async ({ page, open }, made) => {
			const fails: string[] = [];
			// A tool group of more than 30 steps shows 10 at each end and folds the rest into "N more" (#811).
			const id = await createChatThread(
				page,
				"fake-session:many-tools test-9-5",
			);
			made.push(id);
			await open(`/threads/${id}`);
			await expect(page.getByText("All 34 routes read.")).toBeVisible({
				timeout: 45_000,
			});
			// A finished turn holds its steps inside its "Worked for" line.
			const turn = page.getByTestId("turn-fold").first();
			await expect(turn).toBeVisible({ timeout: 15_000 });
			if ((await turn.getAttribute("aria-expanded")) === "false")
				await turn.click();
			const group = page.getByTestId("tools-expand").first();
			await expect(group.or(page.getByTestId("step").first())).toBeVisible();
			if ((await group.count()) > 0) await group.click();

			const titles = async () =>
				(await page.getByTestId("step-title").allTextContents()).map(
					(t) => /part\d\d/.exec(t)?.[0] ?? t,
				);
			const unfold = page.getByTestId("steps-unfold");
			await expect(unfold).toBeVisible();
			const line = (await unfold.textContent())?.trim() ?? "";
			const ends = await titles();
			if (line !== "14 more")
				fails.push(`the fold reads "${line}", not 14 more`);
			const parts = Array.from(
				{ length: 34 },
				(_, i) => `part${String(i + 1).padStart(2, "0")}`,
			);
			if (ends.join() !== [...parts.slice(0, 10), ...parts.slice(-10)].join())
				fails.push(`the group's ends read ${ends.join(", ")}`);
			await unfold.click();
			await expect(unfold).toBeHidden();
			const all = await titles();
			if (all.join() !== parts.join())
				fails.push(`opening it showed ${all.length} of 34, or out of order`);

			return verdict(
				fails,
				`34 steps showed ${ends.length} at the ends around "${line}"; opening it showed ${all.length}; a flagged or asked step staying in view was not exercised`,
			);
		}),
	},
]);
