import { expect } from "@playwright/test";
import { threadPath } from "@prismalens/wire/thread-paths";
import { test } from "../steps/fixtures";

test.use({ colorScheme: "dark" });

for (const width of [390, 1280]) {
	test(`delete thread shots ${width}`, async ({ page, agents, unique }) => {
		agents.install(["claude-agent-acp", "claude"], "claude");
		await page.setViewportSize({ width, height: width === 390 ? 844 : 800 });
		const started = await page.request.post("/api/threads", {
			data: { subject: { kind: "none" }, text: unique("Fix the login redirect"), harness: "claude-code" },
		});
		const { threadId: id } = (await started.json()) as { threadId: string };
		await expect
			.poll(async () => ((await (await page.request.get(`/api${threadPath(id)}`)).json()) as { status: string }).status, { timeout: 30_000 })
			.toBe("completed");
		const batchId = "11111111-1111-4111-8111-111111111111";
		await page.route("**/api/threads/batch/count", (r) =>
			r.fulfill({ json: { batchId, action: "delete", threads: 1, sideQuestions: 2, waiting: 2, editing: 1, running: 1, runningThreads: [{ id, title: "Fix the login redirect" }], subagents: 2, worktrees: [{ dir: "/home/dev/worktrees/pl-fix-login", reason: "unsaved work" }] } }),
		);
		await page.route(`**/api/threads/batch/${batchId}/apply`, (r) =>
			r.fulfill({ json: { batchId, action: "delete", outcomes: [{ id, title: "x", outcome: "done" }], done: 1, undoUntil: new Date(Date.now() + 60_000).toISOString() } }),
		);
		const job = (n: number, createdBy: string) => ({
			job: { id: `j${n}`, name: `Check ${n}`, schedule: "0 9 * * *", recurrence: { type: "cron", expr: "0 9 * * *", timezone: "UTC" }, missedPolicy: "run_once", prompt: "Check", recurring: true, createdBy, skipIfBusy: false, paused: null, next: null, expires: null, pending: false, lastFiredAt: null, skipped: 0, createdAt: "2026-01-01T00:00:00.000Z" },
			description: null, threadId: id, title: "x", repositoryId: null, repositoryName: null, fault: null,
		});
		await page.route(/\/api\/schedules(\?.*)?$/, (r) =>
			r.fulfill({ json: { canEdit: true, schedules: [], inThreads: [job(1, "agent"), job(2, "user")] } }),
		);
		const shot = (what: string) =>
			page.screenshot({ path: `design-shots/delete-thread-${what}-after-${width}-dark.png`, animations: "disabled" });
		await page.goto(`/threads/${id}`);
		await page.locator("main").getByTestId("thread-menu").click();
		await expect(page.getByRole("menuitem", { name: "Delete" })).toBeVisible();
		await shot("menu");
		await page.getByRole("menuitem", { name: "Delete" }).click();
		await expect(page.getByTestId("delete-thread-lines")).toBeVisible();
		await shot("question");
		await page.getByTestId("delete-thread-dialog-ok").click();
		await expect(page.getByTestId("thread-delete-undo")).toBeVisible();
		await shot("undo");
		await page.unrouteAll({ behavior: "ignoreErrors" });
	});
}
