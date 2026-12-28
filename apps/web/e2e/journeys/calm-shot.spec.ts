// Areas (#1419): @area:design
import { expect, type Page } from "@playwright/test";
import { test } from "../steps/fixtures";
import { apiOriginOf, setFirstRunDone, visit } from "../steps/product";
import { designChat } from "./design-chat";
import { addOrOpenProject, fixtureRepo } from "./fresh-workspace";
import { hideQueryDevtools } from "./live-stream-fixtures";

const dir = process.env.WEBSHOT_DIR ?? "design-shots";
const side = process.env.WEBSHOT_SIDE ?? "after";
const now = () => new Date().toISOString();

const row = (n: number, over: Record<string, unknown>) => ({
	id: `f7777777-7777-4777-8777-77777777770${n}`,
	scheduleId: null,
	repositoryId: null,
	subject: "none",
	status: "completed",
	title: "Thread",
	accessLevel: null,
	harness: "claude-code",
	model: null,
	effort: null,
	startedAt: null,
	completedAt: now(),
	summary: null,
	error: null,
	awaitingApprovalAt: null,
	origin: "local",
	schemaVersion: 1,
	createdAt: now(),
	updatedAt: now(),
	section: "active",
	lastActivityAt: now(),
	lastVisitedAt: null,
	settledAt: null,
	unseen: false,
	latestText: "It misses after the nightly flush",
	projectName: "acme/checkout-service",
	titleSetBy: null,
	serviceName: null,
	...over,
});

async function feed(page: Page, selected: string) {
	const waiting = row(1, {
		title: "Restart the cache node",
		status: "running",
		completedAt: null,
		startedAt: now(),
		awaitingApprovalAt: now(),
		section: "needs",
		unseen: true,
	});
	const rows = [
		waiting,
		row(2, {
			title: "Nightly deploy check",
			status: "failed",
			section: "needs",
			state: { status: "failed" },
			error: "The provider closed the connection.",
			harness: "codex",
		}),
		row(3, {
			title: "Unread: queue lag after the release",
			unseen: true,
			harness: "codex",
			pr: { number: 41, tone: "ready" },
		}),
		{ ...row(4, { title: "Why does checkout cache miss", pr: { number: 12, tone: "ready" } }), id: selected },
		row(5, {
			title: "Read: tidy the retry policy of the importer",
			harness: "opencode",
			pr: { number: 7, tone: "ready" },
		}),
		row(6, { title: "Read with a failing pull request", pr: { number: 9, tone: "failing" } }),
		row(7, { title: "Read, no project", projectName: null, harness: "opencode" }),
	];
	await page.route(
		(url) => url.pathname === "/api/threads/feed",
		(route) =>
			route.fulfill({
				json: {
					units: rows.map((r) => ({ section: r.section, threads: [r] })),
					nextCursor: null,
					counts: { needs: 2, working: 0, active: 5, settled: 0 },
				},
			}),
	);
	await page.route(
		(url) => url.pathname === "/api/threads/asks",
		(route) =>
			route.fulfill({
				json: {
					asks: [
						{
							ask: {
								askId: "f8888888-8888-4888-8888-888888888888",
								threadId: waiting.id,
								kind: "permission",
								requiresHost: false,
								source: { kind: "agent" },
								title: "Restart the cache",
								openedAt: now(),
								permission: { toolKind: "execute", options: [] },
							},
							ended: false,
							accessLevel: null,
						},
					],
				},
			}),
	);
}

test("WEBSHOT calm", async ({ page, baseURL, agents }) => {
	test.setTimeout(600_000);
	await hideQueryDevtools(page);
	await setFirstRunDone(page, true, apiOriginOf(baseURL));
	agents.install(["claude-agent-acp"], "claude");
	const checked = await page.request.post("/api/settings/harness/check", {
		data: { id: "claude-code" },
	});
	expect(checked.ok(), await checked.text()).toBe(true);
	for (const name of ["checkout-service", "billing-worker-with-a-long-name"]) {
		await page.goto("/settings?tab=projects&add=1");
		await addOrOpenProject(page, fixtureRepo(name));
	}
	for (const [name, expr] of [
		["Morning check", "0 9 * * 1-5"],
		["Weekly digest of the checkout service and its queues", "0 17 * * 5"],
	]) {
		const made = await page.request.post("/api/schedules", {
			data: { name, brief: "Say what changed since yesterday.", recurrence: { type: "cron", expr, timezone: "UTC" }, harness: "claude-code", model: null, effort: null, missedPolicy: "run_once", catchUpMinutes: 60 },
		});
		expect(made.ok(), await made.text()).toBe(true);
	}
	const thread = await designChat(page, "Explain the cache policy fake-session:success", "completed");
	await feed(page, thread.split("/").pop() ?? "");
	const origin = new URL(baseURL ?? "").origin;
	for (const theme of ["dark", "light"]) {
		await page.context().addCookies([{ name: "prismalens-theme", value: theme, url: `${origin}/` }]);
		for (const [width, height] of [[1280, 900], [390, 844]] as const) {
			await page.setViewportSize({ width, height });
			const shot = async (name: string) => {
				await page.evaluate(() => document.fonts.ready);
				await page.waitForTimeout(1200);
				await page.screenshot({ path: `${dir}/calm-${name}-${side}-${width}-${theme}.png`, animations: "disabled" });
			};
			await visit(page, thread);
			await expect(page.getByTestId("transcript")).toBeVisible();
			await shot("thread");
			if (width === 390) await page.getByRole("button", { name: "Menu" }).click();
			await expect(page.getByTestId("thread-row").filter({ visible: true }).first()).toBeVisible();
			await page.mouse.move(width - 5, height - 5);
			await shot("sidebar");
			for (const [name, path] of [
				["settings", width === 390 ? "/settings" : "/settings?tab=general"],
				["projects", "/settings?tab=projects"],
				["schedules", "/schedules"],
				["usage", "/settings?tab=usage"],
			] as const) {
				await page.goto(path);
				const ready = { projects: "projects-page", schedules: "schedule-row" }[name as string] ?? "settings-frame";
				await expect(page.getByTestId(ready).first()).toBeVisible({ timeout: 15_000 });
				await shot(name);
			}
		}
	}
});
