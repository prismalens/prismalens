// Row 18: ten threads for one hour with fake agents; memory sampled outside by sample.ps1.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { threadPath } from "@prismalens/wire/thread-paths";
import { test } from "../steps/fixtures";
import { startChat } from "../steps/product";

const MINUTES = Number(process.env.BASELINE_MINUTES ?? 60);
const OUT = process.env.BASELINE_OUT ?? ".";

test("baseline: ten threads over an hour", async ({ page }) => {
	test.setTimeout((MINUTES + 15) * 60_000);
	await page.goto("/");
	await expect(page.getByTestId("composer-input")).toBeVisible({ timeout: 30_000 });
	const ids: string[] = [];
	for (let i = 0; i < 10; i++) ids.push(await startChat(page, `baseline thread ${i}`));
	const counts = { sent: 0, refused: 0 };
	const start = Date.now();
	const end = start + MINUTES * 60_000;
	// The last 5 minutes are idle: retained memory is read there.
	for (let n = 0; Date.now() < end - 5 * 60_000; n++) {
		const id = ids[n % ids.length] as string;
		await page.goto(threadPath(id));
		const box = page.getByTestId("composer-input");
		await expect(box).toBeVisible({ timeout: 30_000 });
		await box.pressSequentially(`round ${n}`, { delay: 30 });
		const res = await page.request.post(`/api${threadPath(id)}/messages`, { data: { text: `round ${n}` } });
		counts[res.ok() ? "sent" : "refused"]++;
		writeFileSync(join(OUT, "memory-load.json"), JSON.stringify({ minutes: MINUTES, threads: ids.length, ...counts, lastAt: new Date().toISOString() }));
		await page.mouse.wheel(0, -2000);
		await page.waitForTimeout(3000);
	}
	await page.goto("/");
	await page.waitForTimeout(Math.max(0, end - Date.now()));
});
