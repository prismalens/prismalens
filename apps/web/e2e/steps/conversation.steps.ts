// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { threadPath } from "@prismalens/wire/thread-paths";
import { waitForChat } from "../journeys/design-chat";
import { Given, Then, When } from "./fixtures";
import { sidewaysFaults, visit, waitFor } from "./product";

interface World {
	chat?: { id: string; title: string };
	phone?: Page;
}
const worlds = new WeakMap<Page, World>();
const w = (page: Page): World => {
	let x = worlds.get(page);
	if (!x) {
		x = {};
		worlds.set(page, x);
	}
	return x;
};
function chat(page: Page) {
	const current = w(page).chat;
	if (!current) throw new Error("Missing thread");
	return current;
}

const PAIRED_STATE = () =>
	join(process.env.PRISMALENS_E2E_WORKSPACE_DIR ?? "", "paired-state.json");

async function runOn(
	page: Page,
	name: string,
	session: string,
	accessLevel: "supervised" | "auto-edits" = "supervised",
) {
	const res = await page.request.post("/api/threads", {
		data: {
			text: name + " fake-session:" + session,
			subject: { kind: "none" },
			accessLevel,
		},
	});
	expect(res.status(), await res.text()).toBe(200);
	const { threadId: id } = (await res.json()) as {
		threadId: string;
	};
	w(page).chat = { id, title: name };
}
async function runId(page: Page) {
	return chat(page).id;
}
async function toolResults(page: Page): Promise<number> {
	const res = await page.request.get(
		`/api${threadPath(await runId(page))}/events?limit=200`,
	);
	const { events } = (await res.json()) as { events: { kind: string }[] };
	return events.filter((e) => e.kind === "tool_result").length;
}

async function openConversation(page: Page) {
	await visit(page, threadPath(chat(page).id));
	await expect(page.getByTestId("thread-page")).toBeVisible();
}

/** The box is an editor named by its placeholder: its aria-label carries the words (Composer). */
const box = (page: Page) => page.getByTestId("composer-input");
/** Stop sits in the box while the agent works (RunStrip: "Stop lives in the composer"). */
const stop = (page: Page) => page.getByTestId("composer-stop");

Given(
	"a paired browser at 1440 px and a thread is running",
	async ({ page, unique }) => {
		await page.setViewportSize({ width: 1440, height: 900 });
		await runOn(page, unique("BooklogrLibraryPageSlow"), "tools");
		await waitFor(
			async () => ((await toolResults(page)) >= 4 ? true : undefined),
			"the run's four tool calls",
		);
		await openConversation(page);
	},
);

When("I expand {string}", async ({ page }, _label: string) => {
	// A group folds behind tools-expand once the steps load, yet a failed step keeps its row
	// while folded: a step row is no sign the group opened, so wait for each fold to go (#1154).
	const expand = page.getByTestId("tools-expand");
	await expect(expand.first()).toBeVisible({ timeout: 30_000 });
	await expect(async () => {
		if (await expand.count()) await expand.first().click({ timeout: 1_000 });
		await expect(expand).toHaveCount(0, { timeout: 1_000 });
	}).toPass({ timeout: 15_000 });
	const more = page.getByTestId("steps-unfold");
	await expect(async () => {
		if (await more.count()) await more.first().click({ timeout: 1_000 });
		await expect(more).toHaveCount(0, { timeout: 1_000 });
	}).toPass({ timeout: 15_000 });
	const shown = await page
		.getByTestId("step")
		.evaluateAll((els) => els.map((e) => e.getAttribute("data-step")));
	for (const n of shown) {
		const toggle = page
			.locator(`[data-testid="step"][data-step="${n}"]`)
			.getByTestId("step-toggle");
		if ((await toggle.getAttribute("aria-expanded")) !== "true")
			await toggle.click();
		await expect(toggle).toHaveAttribute("aria-expanded", "true");
	}
});

Then(
	"each row shows the command or path that ran, such as {string} or {string} in {string}",
	async ({ page }, command: string, file: string, folder: string) => {
		const rows = page.getByTestId("step");
		await expect(rows.filter({ hasText: command })).toHaveCount(1);
		await expect(
			rows.getByRole("button", { name: `Read ${file} ${folder}`, exact: true }),
		).toHaveCount(1);
	},
);

Then(
	"no row shows {string} or {string}",
	async ({ page }, a: string, b: string) => {
		const text = await page.getByTestId("transcript").innerText();
		expect(text).not.toContain(a);
		expect(text).not.toContain(b);
	},
);

Then(
	"the run's workspace path appears as {string}",
	async ({ page }, repo: string) => {
		const text = await page.getByTestId("transcript").innerText();
		expect(text).toContain(`${repo}api/models.py`);
		expect(text).not.toMatch(/\/runs\/[0-9a-f-]{36}\//);
	},
);

Then(
	"a refused call reads {string} followed by a plain reason",
	async ({ page }, prefix: string) => {
		const failed = page.locator('[data-testid="step"]').filter({
			has: page.locator('[data-testid="step-verb"]:text("Failed")'),
		});
		await expect(
			failed.getByText(`${prefix} it reaches a host outside the brief.`, {
				exact: true,
			}),
		).toBeVisible();
	},
);

Then(
	"neither the page nor the transcript scrolls sideways at 1440, 1024 or 390 px",
	async ({ page }) => {
		for (const width of [1440, 1024, 390]) {
			await page.setViewportSize({ width, height: 900 });
			await expect
				.poll(() => sidewaysFaults(page), { message: `at ${width}` })
				.toEqual([]);
		}
	},
);

Given(
	"the agent wrote {string} and a {string} heading",
	async ({ page }, _bold: string, _heading: string) => {
		await expect(page.getByTestId("transcript-prose").first()).toBeVisible();
	},
);

Then(
	"I see bold {string}, inline code {string} and a heading {string}",
	async ({ page }, bold: string, code: string, heading: string) => {
		const prose = page.getByTestId("transcript-prose").first();
		await expect(prose.locator("strong")).toHaveText(bold);
		await expect(prose.locator("code").first()).toHaveText(code);
		await expect(prose.locator("h4")).toHaveText(heading);
		await expect(prose).not.toContainText("**");
		await expect(prose).not.toContainText("###");
	},
);

When("I type {string} and press Enter", async ({ page }, text: string) => {
	await box(page).fill(text);
	await box(page).press("Enter");
});

Then(
	'my message shows as "You" with "Delivered at the next pause", and the agent answers it after its current step',
	async ({ page, release }) => {
		const waiting = page.getByTestId("composer-queued");
		await expect(waiting).toHaveCount(1);
		const said = await waiting.innerText();
		release(chat(page).title);
		const mine = page
			.getByTestId("transcript-operator")
			.filter({ hasText: said.trim() });
		await expect(mine).toContainText("You");
		// Delivered, then answered once the agent replies (#1020); the reply can land first.
		await expect(mine.getByTestId("transcript-delivery")).toHaveText(
			/delivered at the next pause|answered/i,
		);
		const text = await mine.locator("p").first().innerText();
		await expect(
			page
				.getByTestId("transcript-prose")
				.filter({ hasText: `On your question (${text})` }),
		).toBeVisible();
		await expect(mine.getByTestId("transcript-delivery")).toHaveText(
			"answered",
		);
	},
);

When(
	"I type {string} and press {string}",
	async ({ page }, text: string, button: string) => {
		await box(page).fill(text);
		if (button === "Send now") {
			await box(page).press("Control+Enter");
		} else {
			await page.getByRole("button", { name: button }).click();
		}
	},
);

Then(
	"the agent's current step ends and my message is answered next",
	async ({ page }) => {
		const mine = page.getByTestId("transcript-operator").last();
		await expect(mine.getByTestId("transcript-delivery")).toHaveText(
			/sent now|answered/i,
		);
		await expect(
			page
				.getByTestId("transcript-prose")
				.filter({ hasText: "On your question (Only the 14:02 deploy)" }),
		).toBeVisible();
	},
);

Then(
	"the box offers a button named {string} while the agent works, and no key names anywhere on screen",
	async ({ page }, name: string) => {
		await expect(stop(page)).toHaveAccessibleName(name);
		await expect(page.locator("kbd:visible")).toHaveCount(0);
		await expect(page.locator("body")).not.toContainText(
			/Ctrl ?Enter|Shift ?Enter/,
		);
	},
);
Given(
	"the laptop and phone show the same working thread",
	async ({ page, browser, unique }) => {
		await page.setViewportSize({ width: 1440, height: 900 });
		await runOn(page, unique("BooklogrQueueLag"), "live");
		// Working means a step is in: the agent has started, not just been spawned.
		await waitFor(
			async () => ((await toolResults(page)) >= 1 ? true : undefined),
			"the run's first tool call",
		);
		await openConversation(page);
		const ctx = await browser.newContext({
			storageState: PAIRED_STATE(),
			viewport: { width: 390, height: 844 },
			hasTouch: true,
		});
		const phone = await ctx.newPage();
		await visit(phone, threadPath(chat(page).id));
		await expect(phone.getByTestId("thread-page")).toBeVisible();
		await expect(phone.getByTestId("composer-input")).toHaveAttribute(
			"aria-label",
			"Message the agent",
		);
		w(page).phone = phone;
	},
);

const phoneOf = (page: Page): Page => {
	const p = w(page).phone;
	if (!p) throw new Error("no phone");
	return p;
};

When("I send {string} from the phone", async ({ page }, text: string) => {
	const phone = phoneOf(page);
	await phone.getByTestId("composer-input").fill(text);
	// The agent is mid-step, so the phone sends now rather than waiting for a pause.
	await phone.getByTestId("composer-input").press("Control+Enter");
});

Then(
	'the laptop shows the message as "You" within 2 seconds',
	async ({ page }) => {
		await expect(
			page
				.getByTestId("transcript-operator")
				.filter({ hasText: "Check the deploy diff" }),
		).toContainText("You", { timeout: 2_000 });
	},
);

When("I press Stop on the laptop", async ({ page }) => {
	await stop(page).click();
});

Then(
	'the phone\'s status line reads "Stopped by you" and its box reads "Reply"',
	async ({ page }) => {
		const phone = phoneOf(page);
		await expect(phone.getByTestId("transcript")).toContainText(
			"Stopped by you",
		);
		await expect(phone.getByTestId("composer-input")).toHaveAttribute(
			"aria-label",
			"Reply",
		);
		await phone.context().close();
	},
);
Given("a thread waits for approval", async ({ page, unique }) => {
	await runOn(page, unique("AskProbe"), "ask");
	await openConversation(page);
});
Then(
	'the transcript says "Asked for approval" where it was asked, and the card holds the answer',
	async ({ page }) => {
		await expect(page.getByTestId("ask-dock")).toBeVisible();
		await expect(page.getByTestId("transcript-ask-ref")).toContainText(
			"Asked for approval",
		);
	},
);

Then(
	"the card shows the line {string} it adds",
	async ({ page }, line: string) => {
		await expect(
			page.getByTestId("ask-dock").getByTestId("step-change"),
		).toHaveText(`+${line}`);
	},
);

Then(
	/^(?:the )?(?:ask )?card names "(.+)"$/,
	async ({ page }, name: string) => {
		const card = page.getByTestId("ask-dock");
		await expect(card).toBeVisible();
		await expect(card).toContainText(name);
	},
);

When(
	/^(?:I click|clicking) "(Allow once|Deny)"(?: on the ask card)?$/,
	async ({ page }, action: string) => {
		const testId = action === "Allow once" ? "ask-dock-allow" : "ask-dock-deny";
		await page.getByTestId(testId).click();
	},
);

Then(
	/^(?:the )?(?:ask )?card reads "(You approved it|You denied it)"$/,
	async ({ page }, text: string) => {
		const line = page.getByTestId("step-ask");
		// The run may end while this reads, folding its turn and then its tool group: open
		// whatever is folded and read the line again, until it reads the answer.
		const folded = page.locator(
			'[data-testid="turn-fold"][aria-expanded="false"], [data-testid="turn-fold-remote"]:not([disabled]), [data-testid="transcript-tools"][data-folded] [data-testid="tools-expand"]:not([disabled])',
		);
		const expectedState = text === "You approved it" ? "approved" : "denied";
		await expect(async () => {
			// Each click changes what is still folded, so take the first one anew.
			while (await folded.count())
				await folded.first().click({ timeout: 1000 });
			await expect(line).toHaveAttribute("data-state", expectedState, {
				timeout: 1000,
			});
			await expect(line).toHaveText(text, { timeout: 1000 });
		}).toPass({ timeout: 20_000 });
	},
);

const TYPED = "Use a temp folder instead";

When("I send a message while the ask is open", async ({ page }) => {
	await expect(page.getByTestId("ask-dock-deny")).toBeVisible();
	const input = page.getByTestId("composer-input");
	await input.fill(TYPED);
	await input.press("Enter");
});

Then(
	"the message waits, and the ask still holds its answer",
	async ({ page }) => {
		await expect(page.getByTestId("composer-queued")).toHaveText([TYPED]);
		await page.reload();
		await expect(page.getByTestId("composer-queued")).toHaveText([TYPED]);
		await expect(page.getByTestId("ask-dock-deny")).toBeEnabled();
		await expect(
			page.getByTestId("transcript-operator").filter({ hasText: TYPED }),
		).toHaveCount(0);
	},
);

Then(
	"the message goes into the conversation and is answered",
	async ({ page }) => {
		await expect(
			page.getByTestId("transcript-operator").filter({ hasText: TYPED }),
		).toHaveCount(1);
		await expect(
			page.getByTestId("transcript-operator").filter({ hasText: TYPED }),
		).toHaveAttribute("data-state", "answered");
		await expect(
			page
				.getByTestId("transcript-prose")
				.filter({ hasText: `On your question (${TYPED})` }),
		).toBeVisible();
		await expect(page.getByTestId("composer-queued")).toHaveCount(0);
		await waitForChat(page, threadPath(chat(page).id), "completed");
	},
);

Then("the ask leaves the dock", async ({ page }) => {
	await expect(page.getByTestId("ask-dock")).toHaveCount(0);
});

Then("the thread completes", async ({ page }) => {
	await waitForChat(page, threadPath(chat(page).id), "completed");
});
Given(
	'a thread asks to edit at "Auto-accept edits"',
	async ({ page, unique }) => {
		await runOn(page, unique("EditsProbe"), "ask", "auto-edits");
		await openConversation(page);
	},
);
Given("a thread requests a mode switch", async ({ page, unique }) => {
	await runOn(page, unique("SwitchModeProbe"), "switch-mode");
	await openConversation(page);
});
Then(
	"the permission control names the mode {string}",
	async ({ page }, mode: string) => {
		await expect(page.getByTestId("access-chip")).toHaveAccessibleName(
			new RegExp(`${mode}, the agent's own mode`),
		);
	},
);
Then(
	"the decision is {string} for {string}",
	async ({ page }, outcome: string, title: string) => {
		await page.getByTestId("decided-toggle").click();
		await expect(page.getByTestId("ask-dock")).toHaveCount(0);
		const row = page.getByTestId("decided-row").filter({ hasText: title });
		await expect(row).toBeVisible();
		await expect(row).toHaveAttribute("data-outcome", outcome);
	},
);
