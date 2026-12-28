// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:thread

import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { threadPath } from "@prismalens/wire/thread-paths";
import { fakeEffects } from "../../../../scripts/fakes/fake-acp-agent.mjs";
import { test } from "../steps/fixtures";
import { sidewaysFaults, visit, waitForRun } from "../steps/product";

test.use({ permissions: ["clipboard-read", "clipboard-write"] });

async function start(page: Page, title: string, session: string) {
	const res = await page.request.post("/api/threads", {
		data: {
			text: `${title} fake-session:${session}`,
			subject: { kind: "none" },
			accessLevel: "supervised",
		},
	});
	expect(res.status(), await res.text()).toBe(200);
	return ((await res.json()) as { threadId: string }).threadId;
}

const completed = (page: Page, id: string) =>
	waitForRun(page, id, (r) => r.status === "completed", "the turn to finish");

async function finished(page: Page, title: string, session: string) {
	const id = await start(page, title, session);
	await completed(page, id);
	await visit(page, threadPath(id));
	return id;
}

const turn = (page: Page) => page.getByTestId("turn-fold");
const lines = (page: Page) => page.getByTestId("tools-expand");
const stepNamed = (page: Page, name: string) =>
	page.getByTestId("step").filter({
		has: page.getByTestId("step-title").getByText(name, { exact: true }),
	});

/** Opens the finished turn and the first stretch of work in it. */
async function openWork(page: Page) {
	await turn(page).click();
	await lines(page).first().click();
}

async function finishedTurnJourney(page: Page, title: string) {
	await finished(page, title, "transcript-finished");
	await expect(turn(page)).toHaveText(
		/^Worked for \d+s · edited app\.py, ran 3 commands$/,
	);
	await expect(turn(page)).toHaveAttribute("aria-expanded", "false");
	await expect(page.getByTestId("step")).toHaveCount(0);
	await expect(page.getByTestId("step-output")).toHaveCount(0);

	await turn(page).focus();
	await page.keyboard.press("Enter");
	await expect(turn(page)).toHaveAttribute("aria-expanded", "true");
	await expect(lines(page)).toHaveCount(2);
	await expect(page.getByTestId("step")).toHaveCount(0);

	await lines(page).first().focus();
	await page.keyboard.press("Enter");
	await expect(page.getByTestId("step-title")).toHaveText([
		"app.py",
		"make build",
	]);
	await expect(page.getByTestId("step-body")).toHaveCount(0);

	const build = stepNamed(page, "make build");
	await build.getByTestId("step-toggle").focus();
	await page.keyboard.press("Enter");
	await expect(page.getByTestId("step-body")).toHaveCount(1);
	await expect(build.getByTestId("step-command").locator("code")).toHaveText(
		"make build",
	);
	await expect(build.getByTestId("step-output")).toHaveText("build finished");
}

test("a finished turn is one line that opens by keyboard to its work, and only an opened step shows output", async ({
	page,
	unique,
}) => {
	await page.setViewportSize({ width: 1440, height: 900 });
	await finishedTurnJourney(page, unique("FinishedTurn"));
});

test("a failed command marks the closed turn, and the mark leads to the failed step", async ({
	page,
	unique,
}) => {
	await finished(page, unique("FailedStep"), "transcript-failed");
	const mark = turn(page).getByTestId("tools-failed");
	await expect(mark).toHaveText("1");
	await mark.click();
	await page.getByRole("button", { name: /^1 failed.*Show it$/ }).click();
	const failed = stepNamed(page, "make check");
	await expect(failed).toBeInViewport();
	await expect(failed.getByTestId("step-verb")).toHaveText("Failed");
	await expect(failed.getByTestId("step-exit")).toHaveText("exit 2");
});

test("an edit step shows its change under its file name, and a denied edit is never called Edited or Wrote", async ({
	page,
	unique,
}) => {
	const id = await start(page, unique("DeniedEdit"), "transcript-denied");
	await visit(page, threadPath(id));
	await page.getByTestId("ask-dock-deny").click();
	await completed(page, id);
	await page.reload();

	await expect(turn(page)).toHaveText(/^Worked for \d+s · edited kept\.py$/);
	await turn(page).click();
	const kept = stepNamed(page, "kept.py");
	await expect(kept.getByTestId("step-verb")).toHaveText("Edited");
	await kept.getByTestId("step-toggle").click();
	await expect(
		kept.getByTestId("step-change").locator(":scope > span"),
	).toHaveText(["-a = 1", "+a = 2"]);
	const refused = page
		.getByTestId("transcript-ask")
		.filter({ hasText: "refused.py" });
	await expect(refused).toContainText("You declined");
	await refused.getByTestId("ask-receipt-what").click();
	await expect(
		refused.getByTestId("step-change").locator(":scope > span"),
	).toHaveText(["-b = 1", "+b = 2"]);
	await expect(refused).not.toContainText(/Edited|Wrote/);
});

test("a successful, a failed and a stopped command each show their state, and copying one starts nothing", async ({
	page,
	unique,
}) => {
	const id = await start(page, unique("Commands"), "transcript-commands");
	await visit(page, threadPath(id));
	await expect(page.getByTestId("transcript")).toContainText("Three commands.");
	await page.getByTestId("composer-stop").click();
	await waitForRun(page, id, (r) => r.status !== "running", "the stop");
	await page.reload();
	await expect(page.getByTestId("transcript")).toContainText("Stopped by you");
	await openWork(page);

	const command = "printf '%s' \"$HOME\" --depth 2";
	const ok = page.getByTestId("step").nth(0);
	const bad = page.getByTestId("step").nth(1);
	const cut = page.getByTestId("step").nth(2);
	await expect(ok.getByTestId("step-verb")).toHaveText("Ran");
	await expect(ok.getByTestId("step-exit")).toHaveCount(0);
	await expect(ok.getByTestId("step-why")).toHaveCount(0);
	await expect(bad.getByTestId("step-verb")).toHaveText("Failed");
	await expect(bad.getByTestId("step-exit")).toHaveText("exit 2");
	await expect(cut.getByTestId("step-title")).toHaveText("make watch");
	await expect(cut.getByTestId("step-why")).toHaveText(
		"The turn ended before this call answered.",
	);

	const events = async () => {
		const res = await page.request.get(
			`/api${threadPath(id)}/events?limit=200`,
		);
		return ((await res.json()) as { events: unknown[] }).events.length;
	};
	const before = await events();
	await ok.getByTestId("step-toggle").click();
	await ok
		.getByTestId("step-command")
		.getByRole("button", { name: "Copy command" })
		.click();
	await expect
		.poll(() => page.evaluate(() => navigator.clipboard.readText()))
		.toBe(command);
	await waitForRun(page, id, (r) => r.status !== "running", "no new run");
	expect(await events()).toBe(before);
});

test("addresses in a message keep their targets, and an image that cannot load shows its words", async ({
	page,
	unique,
}) => {
	await finished(page, unique("Links"), "transcript-links");
	const prose = page.getByTestId("transcript-prose").last();
	await expect(prose.getByRole("link")).toHaveCount(2);
	await expect(prose.getByRole("link").nth(0)).toHaveAttribute(
		"href",
		"https://code.example/acme/shop/pull/12",
	);
	await expect(prose.getByRole("link").nth(1)).toHaveAttribute(
		"href",
		"https://docs.example/runbook?step=2#restart",
	);
	await expect(prose.getByTestId("prose-image-missing")).toHaveText(
		"queue depth graph (image not shown)",
	);
	await expect(prose.locator("img")).toHaveCount(0);
});

test("a reader scrolled up is not moved by new writing, returns to the end, and answers an approval once", async ({
	page,
	unique,
	release,
}) => {
	await page.setViewportSize({ width: 1280, height: 720 });
	const effects = () =>
		fakeEffects(
			join(process.env.PRISMALENS_E2E_WORKSPACE_DIR ?? "", "fake-agent-state"),
		).length;
	const before = effects();
	const title = unique("ScrolledUp");
	const id = await start(page, title, "transcript-scroll");
	await visit(page, threadPath(id));
	const last = page.getByText("Survey line 60 holds.", { exact: true });
	await expect(last).toBeInViewport();

	await last.hover();
	await page.mouse.wheel(0, -600);
	await expect(last).not.toBeInViewport();
	const read = page.getByText("Survey line 30 holds.", { exact: true });
	await expect(read).toBeInViewport();
	const top = async () => Math.round((await read.boundingBox())?.y ?? -1);
	const was = await top();

	release(title);
	await expect(page.getByTestId("ask-dock")).toContainText("make release");
	// The new writing waits behind the button; only the request shows itself at once.
	const toNew = page.getByRole("button", { name: "New messages" });
	await expect(toNew).toBeVisible();
	await expect(page.getByText("Later note 20 arrived.")).toHaveCount(0);
	expect(await top()).toBe(was);

	await toNew.click();
	await expect(page.getByText("Later note 20 arrived.")).toBeInViewport();

	await page.getByTestId("ask-dock-allow").click();
	await expect(page.getByTestId("ask-dock")).toHaveCount(0);
	await completed(page, id);
	await page.reload();
	await turn(page).click();
	// The opened turn is long, and only the rows near the view are drawn.
	await expect(async () => {
		await page
			.getByTestId("transcript-scroller")
			.evaluate((el) => el.scrollTo(0, el.scrollHeight));
		await expect(page.getByTestId("step-approved")).toHaveText(
			["You approved"],
			{ timeout: 1000 },
		);
	}).toPass({ timeout: 15_000 });
	// The closed step notes it; opened, it says it whole.
	await page
		.getByTestId("step")
		.filter({ has: page.getByTestId("step-approved") })
		.getByTestId("step-toggle")
		.click();
	await expect(page.getByTestId("step-ask")).toHaveText(["You approved it"]);
	expect(effects() - before).toBe(1);
});

test("a page an agent wrote is drawn in its step, and nothing in it runs", async ({
	page,
	unique,
}) => {
	await finished(page, unique("PageStep"), "transcript-page");
	await turn(page).click();
	await stepNamed(page, "report.html").getByTestId("step-toggle").click();
	await expect(page.getByTestId("step-page")).toHaveAttribute("sandbox", "");
	const frame = page.frameLocator('[data-testid="step-page"]');
	await expect(frame.locator("h1")).toHaveText("Latency");
	await expect(frame.locator("script")).toHaveCount(0);
	await expect(frame.locator("[onerror]")).toHaveCount(0);
});

test("sending a message to a finished thread puts no new-since line above it", async ({
	page,
	unique,
}) => {
	const id = await finished(page, unique("NewSince"), "transcript-finished");
	await expect(turn(page)).toBeVisible();
	await page.getByTestId("composer-input").fill("Check the limit again");
	await page.getByTestId("composer-input").press("Enter");
	await expect(page.getByText("Noted: Check the limit again.")).toBeVisible();
	await completed(page, id);
	await expect(page.getByTestId("unseen-divider")).toHaveCount(0);
});

test("on a phone the finished turn opens the same way and nothing scrolls sideways", async ({
	page,
	unique,
}) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await finishedTurnJourney(page, unique("PhoneTurn"));
	await expect.poll(() => sidewaysFaults(page)).toEqual([]);
});

test("a finished thread read once opens again without a new-since line", async ({
	page,
	unique,
}) => {
	const readCall = (method: string) =>
		page.waitForResponse(
			(r) => r.request().method() === method && r.url().endsWith("/read"),
		);
	const marked = readCall("POST");
	await finished(page, unique("ReadOnce"), "transcript-finished");
	await marked;
	const opened = readCall("GET");
	await page.reload();
	expect(await (await opened).json()).toMatchObject({
		firstUnseen: null,
		newCount: 0,
	});
	await expect(page.getByText("Both pass.")).toBeVisible();
	await expect(page.getByTestId("unseen-divider")).toHaveCount(0);
});

for (const place of ["a phone's answer", "a sub-agent's pane"] as const)
	test(`the bar over text selected in ${place} stays inside the window`, async ({
		page,
		unique,
	}) => {
		const phone = place === "a phone's answer";
		const width = phone ? 390 : 1280;
		await page.setViewportSize({ width, height: 844 });
		await finished(
			page,
			unique("QuoteBar"),
			phone ? "transcript-finished" : "promote-sub-done",
		);
		if (!phone) {
			await turn(page).click();
			await page.getByTestId("subagent-open").click();
		}
		await (phone ? page : page.getByTestId("subagent-pane"))
			.getByTestId("transcript-prose")
			.last()
			.evaluate((el) => getSelection()?.selectAllChildren(el));
		const bar = page.getByTestId("quote-popover");
		await expect(bar.getByRole("button")).toHaveText([
			"Quote",
			"Ask in a new thread",
			"Quote in another thread",
			"Ask aside",
		]);
		const box = await bar.boundingBox();
		if (!box) throw new Error("the bar has no box");
		expect(box.x).toBeGreaterThanOrEqual(8);
		expect(box.x + box.width).toBeLessThanOrEqual(width - 8);
	});
