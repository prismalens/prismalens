// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:thread/composer

import { expect, type Page } from "@playwright/test";
import { threadPath } from "@prismalens/wire/thread-paths";
import { test } from "../steps/fixtures";
import { visit, waitForRun } from "../steps/product";

const DRAFT = "A message I am still writing";
const OWN = "since the last deploy";

/** A sideways drag by finger, or a wheel, over the questions. */
async function slide(page: Page, touch: boolean, to: "back" | "on") {
	const track = page.getByTestId("ask-dock-track");
	const box = await track.boundingBox();
	if (!box) throw new Error("the questions are not on screen");
	const y = box.y + box.height / 2;
	const far = (to === "on" ? 1 : -1) * box.width * 0.8;
	// From one edge toward the other: a finger that leaves the screen moves nothing.
	const x = box.x + box.width * (to === "on" ? 0.9 : 0.1);
	if (!touch) {
		await page.mouse.move(x, y);
		await page.mouse.wheel(far, 0);
		return;
	}
	const cdp = await page.context().newCDPSession(page);
	// Each point of the drag, as a finger reports it: the synthesized gesture sent no move here.
	const touchAt = (
		type: "touchStart" | "touchMove" | "touchEnd",
		at?: number,
	) =>
		cdp.send("Input.dispatchTouchEvent", {
			type,
			touchPoints: at === undefined ? [] : [{ x: at, y }],
		});
	await touchAt("touchStart", x);
	for (let i = 1; i <= 10; i++) await touchAt("touchMove", x - (far * i) / 10);
	await touchAt("touchEnd");
	await cdp.detach();
}

/** Turns the preview these questions are drawn by on or off, as its switch in Settings does. */
const preview = async (page: Page, on: boolean) => {
	const res = await page.request.put("/api/previews/sideways-questions", {
		data: { on },
	});
	expect(res.status(), await res.text()).toBe(200);
};
test.beforeEach(({ page }) => preview(page, true));
test.afterEach(({ page }) => preview(page, false));

for (const [name, viewport, touch] of [
	["a desktop", { width: 1280, height: 800 }, false],
	["a phone", { width: 390, height: 844 }, true],
] as const)
	test.describe(() => {
		test.use({ viewport, hasTouch: touch });

		test(`on ${name}, four questions take an own answer from the message box and give the draft back`, async ({
			page,
			unique,
			release,
		}) => {
			const title = unique("Four questions");
			const made = await page.request.post("/api/threads", {
				data: {
					text: `${title} fake-session:elicit-four`,
					subject: { kind: "none" },
					accessLevel: "supervised",
				},
			});
			expect(made.status(), await made.text()).toBe(200);
			const { threadId: id } = (await made.json()) as {
				threadId: string;
			};
			await visit(page, threadPath(id));
			// The turn is live, its question held until the release below.
			await expect(page.getByTestId("composer-stop")).toBeVisible();
			const box = page.locator('.ProseMirror[contenteditable="true"]');
			await box.click();
			await page.keyboard.type(DRAFT);
			// A question that arrives within 3 s of a key leaves the box a message.
			await page.waitForTimeout(3_100);
			release(title);

			const card = page.getByTestId("ask-dock");
			const step = page.getByTestId("ask-dock-step");
			const question = page.getByTestId("ask-dock-question");
			const heights: number[] = [];
			/** The step is up, and past the moment in which a press was meant for the one before. */
			const at = async (n: number) => {
				await expect(step).toHaveText(`${n} of 4`);
				await page.waitForTimeout(500);
				heights.push((await card.boundingBox())?.height ?? 0);
			};
			const option = (label: string) =>
				question.getByTestId("ask-dock-option").filter({ hasText: label });

			await at(1);
			await expect(box).toHaveText(DRAFT);
			await option("Staging").click();

			await at(2);
			await expect(box).toHaveText("");
			await expect(box.locator("[data-placeholder]")).toHaveAttribute(
				"data-placeholder",
				"Type your own answer",
			);
			await box.click();
			await page.keyboard.type(OWN);
			const kept = () =>
				page.evaluate(() =>
					Object.keys(localStorage).filter((k) => k.startsWith("pl.ask.")),
				);
			expect(await kept()).toHaveLength(1);
			await page.reload();
			await at(2);
			await expect(box).toHaveText(OWN);
			// Question 1's pick is checked on the way back to it.
			await slide(page, touch, "back");
			await at(1);
			await expect(box).toHaveText(DRAFT);
			await expect(option("Staging")).toHaveAttribute("aria-pressed", "true");
			await slide(page, touch, "on");
			await at(2);
			await expect(box).toHaveText(OWN);
			await page.getByTestId("ask-dock-next").click();

			await at(3);
			await expect(box).toHaveText(DRAFT);
			// The phone leaves this one blank.
			if (!touch) {
				await option("Unit tests").click();
				await option("Lint").click();
			}
			await page.getByTestId("ask-dock-next").click();

			await at(4);
			await option("Tonight").click();
			await at(4);
			expect(new Set(heights).size, `card heights ${heights}`).toBe(1);
			expect(heights[0]).toBeGreaterThan(0);

			const answered = page.waitForResponse(
				(r) =>
					r.request().method() === "POST" &&
					new URL(r.url()).pathname.startsWith(`/api${threadPath(id)}/asks/`),
			);
			await page.getByTestId("ask-dock-submit").click();
			const response = await answered;
			expect(response.request().postDataJSON()).toEqual({
				answer: {
					kind: "question",
					answers: {
						question_0: { options: ["staging"] },
						question_1: { options: [], other: OWN },
						...(touch ? {} : { question_2: { options: ["unit", "lint"] } }),
						question_3: { options: ["tonight"] },
					},
				},
			});
			expect({
				status: response.status(),
				body: await response.json(),
			}).toEqual({ status: 200, body: { outcome: "answered" } });
			// What reached the agent, in its own words.
			const content = {
				question_0: "staging",
				question_1_custom: OWN,
				...(touch ? {} : { question_2: ["unit", "lint"] }),
				question_3: "tonight",
			};
			await waitForRun(
				page,
				id,
				(r) => r.status === "completed",
				"the turn to finish",
			);
			const events = await page.request.get(
				`/api${threadPath(id)}/events?limit=200`,
			);
			expect(await events.text()).toContain(
				JSON.stringify(
					`You answered: ${JSON.stringify({ action: "accept", content })}`,
				).slice(1, -1),
			);
			await expect(box).toHaveText(DRAFT);
			expect(await kept()).toEqual([]);
		});
	});
