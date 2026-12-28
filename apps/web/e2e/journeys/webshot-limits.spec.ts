// @area:settings
import { expect } from "@playwright/test";
import { test } from "../steps/fixtures";

const WHEN = process.env.SHOT_WHEN ?? "after";

const completedThread = (node: unknown): string | null => {
	if (typeof node !== "object" || node === null) return null;
	const o = node as { id?: unknown; status?: unknown };
	if (o.status === "completed" && typeof o.id === "string") return o.id;
	for (const child of Object.values(node)) {
		const hit = completedThread(child);
		if (hit) return hit;
	}
	return null;
};

for (const width of [390, 1280]) {
	test(`WEBSHOT runs at once ${width}`, async ({ page }) => {
		await page.emulateMedia({ colorScheme: "dark" });
		await page.setViewportSize({ width, height: 844 });
		await page.goto("/settings?q=Runs%20at%20once");
		await expect(page.getByText("Runs at once").first()).toBeVisible({ timeout: 30_000 });
		await page.screenshot({ path: `design-shots/runs-at-once-${WHEN}-${width}-dark.png` });
	});

	test(`WEBSHOT three wakes ${width}`, async ({ page }) => {
		await page.emulateMedia({ colorScheme: "dark" });
		await page.setViewportSize({ width, height: 844 });
		const made = await page.request.post("/api/threads", {
			data: { subject: { kind: "none" }, text: "fake-session:subagents-flat Send two helpers", harness: "claude-code" },
		});
		expect(made.status(), await made.text()).toBe(200);
		const { threadId } = (await made.json()) as { threadId: string };
		await expect
			.poll(async () => ((await (await page.request.get(`/api/threads/${threadId}`)).json()) as { status: string }).status, { timeout: 60_000 })
			.toBe("completed");
		const feed = await (await page.request.get("/api/threads/feed")).json();
		const id = completedThread(feed) ?? threadId;
		expect(id).not.toBeNull();
		await page.route("**/api/threads/*/scheduled", (route) =>
			route.fulfill({
				json: {
					stopped: 3,
					items: [1, 2, 3].map((n) => ({
						type: "wake",
						id: `00000000-0000-4000-8000-00000000000${n}`,
						at: new Date(Date.now() + n * 600_000).toISOString(),
						reason: `look again ${n}`,
						paused: true,
					})),
				},
			}),
		);
		await page.goto(`/threads/${id}`);
		await expect(page.getByText("3 wakes paused")).toBeVisible({ timeout: 30_000 });
		await page.screenshot({ path: `design-shots/three-wakes-${WHEN}-${width}-dark.png` });
	});
}
