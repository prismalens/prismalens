// Areas (#1419): @area:core
import { expect } from "@playwright/test";
import { test } from "../steps/fixtures";

const dir = process.env.WEBSHOT_DIR ?? "design-shots";
const side = process.env.WEBSHOT_SIDE ?? "after";

test("WEBSHOT schedules", async ({ page, baseURL }) => {
	test.setTimeout(180_000);
	await page.context().addCookies([{ name: "prismalens-theme", value: "dark", url: `${new URL(baseURL ?? "").origin}/` }]);
	const ids: string[] = [];
	for (const [name, expr] of [["Morning check", "0 9 * * 1-5"], ["Weekly digest of the checkout service and its queues", "0 17 * * 5"]]) {
		const made = await page.request.post("/api/schedules", {
			data: { name, brief: "Check the checkout and say what changed since yesterday.", recurrence: { type: "cron", expr, timezone: "UTC" }, harness: "opencode", model: null, effort: null, missedPolicy: "run_once", catchUpMinutes: 60 },
		});
		expect(made.ok(), await made.text()).toBe(true);
		ids.push(((await made.json()) as { id: string }).id);
	}
	for (const [width, height] of [[1280, 900], [390, 844]] as const) {
		await page.setViewportSize({ width, height });
		const shot = async (name: string) => {
			await page.evaluate(() => document.fonts.ready);
			await page.waitForTimeout(800);
			await page.screenshot({ path: `${dir}/schedules-${name}-${side}-${width}-dark.png` });
		};
		await page.goto("/settings?tab=triggers");
		await expect(page.getByText("Morning check").first()).toBeVisible({ timeout: 20_000 });
		await shot("list");
		await page.getByTestId("new-schedule").first().click();
		await expect(page.getByRole("dialog")).toBeVisible();
		await shot("form");
		await page.goto(`/schedules/${ids[0]}`);
		await expect(page.getByRole("heading", { name: "Morning check" })).toBeVisible({ timeout: 20_000 });
		await shot("page");
	}
});

test("WEBSHOT a typed message survives Escape then Cancel", async ({ page }) => {
	await page.goto("/settings?tab=triggers");
	await page.getByTestId("new-schedule").first().click();
	const dialog = page.getByTestId("schedule-form");
	const box = dialog.locator("[contenteditable=true], textarea").first();
	await box.click();
	await page.keyboard.type("typed here");
	await page.keyboard.press("Escape");
	const ask = page.getByRole("alertdialog");
	await ask.getByRole("button", { name: "Cancel" }).click();
	await expect(ask).toBeHidden();
	await expect(dialog.getByTestId("composer-editor")).toContainText("typed here");
	await expect(dialog.getByTestId("schedule-name")).toHaveValue("typed here");
});

test("WEBSHOT a thread schedule's history", async ({ page, baseURL }) => {
	test.setTimeout(180_000);
	await page.context().addCookies([{ name: "prismalens-theme", value: "dark", url: `${new URL(baseURL ?? "").origin}/` }]);
	const threadId = "11111111-1111-4111-8111-111111111111";
	const day = (back: number, h: number, m: number) => {
		const d = new Date();
		d.setDate(d.getDate() - back);
		d.setHours(h, m, 0, 0);
		return d.toISOString();
	};
	const job = {
		id: "j-shot",
		name: "Watch the error rate",
		schedule: "*/30 * * * *",
		recurrence: { type: "interval", everyMinutes: 30, anchorAt: day(3, 0, 0) },
		missedPolicy: "run_once",
		prompt: "Read the error rate and say what changed since the last look.",
		recurring: true,
		createdBy: "user",
		skipIfBusy: false,
		paused: null,
		next: day(-1, 10, 30),
		expires: null,
		pending: false,
		lastFiredAt: day(0, 0, 30),
		skipped: 0,
		createdAt: day(3, 0, 0),
	};
	await page.route(/\/api\/schedules(\?.*)?$/, async (route) => {
		if (route.request().method() !== "GET") return route.continue();
		const res = await route.fetch();
		await route.fulfill({
			response: res,
			json: {
				...(await res.json()),
				inThreads: [{ job, description: "Every 30 minutes", threadId, title: "Find out why checkout is slow on Mondays", repositoryId: null, repositoryName: null, fault: null }],
			},
		});
	});
	const said = (back: number, h: number, m: number, reply: string | null) => ({ threadId, title: null, key: `k${back}-${h}-${m}`, at: day(back, h, m), reply });
	const ymd = (back: number) => {
		const d = new Date(day(back, 12, 0));
		return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
	};
	await page.route(/\/cron\/j-shot\/messages/, (route) => {
		const asked = new URL(route.request().url()).searchParams.get("day");
		const messages = asked
			? [23, 22, 21, 20, 19].map((h) => said(2, h, 30, "Nothing changed since the last look."))
			: [
					said(0, 10, 0, "Nothing changed since 09:30."),
					said(0, 9, 30, "The stock import has the same lock. It runs on Sundays, so nobody noticed it."),
					said(0, 9, 0, "Two slow checkouts since 08:30. Both waited for the list of currencies."),
					said(0, 8, 30, "Nothing changed since 08:00."),
					said(0, 8, 0, "The error rate is 0.2%. Overnight it was between 0.1% and 0.3%."),
					said(0, 7, 30, "Nothing changed since 07:00."),
					said(0, 7, 0, "Nothing changed since 06:30."),
					said(1, 23, 30, "The error rate is 0.3%. Two payments timed out."),
					said(1, 23, 0, "Nothing changed since 22:30."),
					said(1, 22, 30, "Nothing changed since 22:00."),
				];
		return route.fulfill({
			json: {
				messages,
				nextCursor: asked ? null : "more",
				older: asked
					? null
					: { total: 74, days: [{ day: ymd(1), count: 31 }, { day: ymd(2), count: 21 }, { day: ymd(3), count: 22 }] },
			},
		});
	});
	for (const [width, height] of [[1280, 900], [390, 844]] as const) {
		await page.setViewportSize({ width, height });
		await page.goto("/schedules/j-shot");
		await expect(page.getByTestId("schedule-sent-row").first()).toBeVisible({ timeout: 20_000 });
		await page.evaluate(() => document.fonts.ready);
		await page.waitForTimeout(800);
		await page.getByTestId("schedule-sent-rest").last().scrollIntoViewIfNeeded();
		await page.screenshot({ path: `${dir}/schedules-history-after-${width}-dark.png`, fullPage: true });
		await page.getByRole("button", { name: "21 messages" }).click();
		await expect(page.getByTestId("schedule-sent-row")).toHaveCount(15);
		await page.waitForTimeout(800);
		await page.screenshot({ path: `${dir}/schedules-history-open-after-${width}-dark.png`, fullPage: true });
	}
});

test("WEBSHOT schedules that have a fault", async ({ page, baseURL }) => {
	test.setTimeout(180_000);
	await page.context().addCookies([{ name: "prismalens-theme", value: "dark", url: `${new URL(baseURL ?? "").origin}/` }]);
	const made = await page.request.post("/api/schedules", {
		data: { name: "Nightly checkout report", brief: "Check the checkout and say what changed since yesterday.", recurrence: { type: "cron", expr: "0 2 * * *", timezone: "UTC" }, harness: "opencode", model: null, effort: null, missedPolicy: "run_once", catchUpMinutes: 60 },
	});
	expect(made.ok(), await made.text()).toBe(true);
	const { id } = (await made.json()) as { id: string };
	await page.route(/\/api\/schedules(\?.*)?$/, async (route) => {
		if (route.request().method() !== "GET") return route.continue();
		const res = await route.fetch();
		const body = (await res.json()) as { schedules: { id: string }[]; inThreads: unknown[] };
		await route.fulfill({
			response: res,
			json: {
				...body,
				inThreads: [
					{
						job: { id: "j-gone", name: "Watch the error rate", schedule: "*/30 * * * *", recurrence: { type: "cron", expr: "*/30 * * * *", timezone: "UTC" }, missedPolicy: "run_once", prompt: "Read the error rate and say what changed since the last look.", recurring: true, createdBy: "user", skipIfBusy: false, paused: null, next: "2027-03-03T09:00:00.000Z", expires: null, pending: false, lastFiredAt: null, skipped: 0, createdAt: "2026-12-01T00:00:00.000Z" },
						description: "Every 30 minutes",
						threadId: null,
						title: null,
						repositoryId: null,
						repositoryName: null,
						fault: { kind: "thread_gone" },
					},
				],
				schedules: body.schedules.map((s) =>
					s.id === id ? { ...s, repositoryId: "p-shot", repositoryName: "acme/checkout", fault: { kind: "folder_missing" } } : s,
				),
			},
		});
	});
	for (const [width, height] of [[1280, 900], [390, 844]] as const) {
		await page.setViewportSize({ width, height });
		await page.goto("/settings?tab=triggers");
		await expect(page.getByRole("button", { name: /Find folder/ })).toBeVisible({ timeout: 20_000 });
		await expect(page.getByRole("button", { name: "Pick a thread" })).toBeVisible();
		await page.evaluate(() => document.fonts.ready);
		await page.waitForTimeout(800);
		await page.screenshot({ path: `${dir}/schedules-faults-after-${width}-dark.png` });
	}
});
