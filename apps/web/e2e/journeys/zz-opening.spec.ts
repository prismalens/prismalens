// Row 17: opening times. Copied into e2e/journeys by after-restart.sh, never committed.
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Locator, type Page } from "@playwright/test";
import { threadPath } from "@prismalens/wire/thread-paths";
import { test } from "../steps/fixtures";
import { startChat } from "../steps/product";
import { seedLongThread } from "./long-thread-fixtures";
import { settled, trackRequests } from "./settled";

const SAMPLES = Number(process.env.BASELINE_SAMPLES ?? 5);
const OUT = process.env.BASELINE_OUT ?? "baseline-opening";
// 1x1 red PNG.
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==";

function repo(): string {
	const dir = mkdtempSync(join(tmpdir(), "baseline-repo-"));
	const git = (...a: string[]) => execFileSync("git", a, { cwd: dir });
	git("init", "-q", "-b", "main");
	const code = Array.from({ length: 300 }, (_, i) => `const v${i} = ${i};`).join("\n");
	writeFileSync(join(dir, "app.ts"), code);
	writeFileSync(join(dir, "page.html"), "<!doctype html><h1>Baseline page</h1><p>Made-up data.</p>");
	writeFileSync(join(dir, "pic.png"), Buffer.from(PNG, "base64"));
	git("add", "-A");
	git("-c", "user.name=agent", "-c", "user.email=agent@example.invalid", "commit", "-qm", "seed");
	writeFileSync(join(dir, "app.ts"), code.replace("const v10 = 10;", "const v10 = 1000;"));
	return dir;
}

/** ms from the action until `ready` is visible. */
async function time(act: () => Promise<unknown>, ready: Locator): Promise<number> {
	const t = performance.now();
	await act();
	await expect(ready).toBeVisible({ timeout: 30_000 });
	return Math.round(performance.now() - t);
}

const turn = (page: Page, text: string) => page.locator("[data-testid=transcript] [data-at]").filter({ hasText: text }).first();

test("baseline: opening times per surface", async ({ page }) => {
	test.setTimeout(900_000);
	// A missing control fails its surface instead of hanging the run.
	page.setDefaultTimeout(30_000);
	mkdirSync(OUT, { recursive: true });
	const results: Record<string, number[] | string> = {};
	const save = () => writeFileSync(join(OUT, "opening.json"), JSON.stringify({ samples: SAMPLES, at: new Date().toISOString(), results }, null, 2));
	// One failed surface is recorded and the rest still measured.
	const surface = async (name: string, sample: () => Promise<number>) => {
		const got: number[] = [];
		try {
			for (let i = 0; i < SAMPLES; i++) {
				const ms = await sample();
				got.push(ms);
				appendFileSync(join(OUT, "opening.jsonl"), `${JSON.stringify({ surface: name, i, ms, boot: process.env.BASELINE_BOOT, at: new Date().toISOString() })}\n`);
			}
			results[name] = got;
			await page.screenshot({ path: join(OUT, `ready-${name}.png`) });
		} catch (e) {
			await page.screenshot({ path: join(OUT, `failed-${name}.png`) });
			writeFileSync(join(OUT, `failed-${name}.txt`), await page.getByTestId("thread-panel").ariaSnapshot().catch(() => ""));
			writeFileSync(join(OUT, `failed-${name}.html`), await page.getByTestId("thread-panel").innerHTML().catch(() => ""));
			results[name] = `FAILED after ${JSON.stringify(got)}: ${String(e).slice(0, 400)}`;
		}
		save();
	};
	// seed:long-thread replaces its own rows, so the short thread is a real one-turn thread.
	seedLongThread(5000);
	await page.goto("/");
	await startChat(page, "Zebra short thread");
	const home = async () => {
		await page.goto("/");
		await expect(page.getByTestId("composer-input")).toBeVisible({ timeout: 30_000 });
		trackRequests(page);
		await settled(page);
	};
	const open = async (title: string, ready: Locator) => {
		await page.keyboard.press("Control+k");
		await page.getByTestId("thread-search-input").fill(title);
		const hit = page.getByTestId("thread-search-result").first();
		await expect(hit).toBeVisible();
		return time(() => hit.click(), ready);
	};
	await surface("thread-short-cold", async () => {
		await home();
		return open("Zebra short", turn(page, "Zebra short thread"));
	});
	await surface("thread-5000-cold", async () => {
		await home();
		return open("Long thread (5,000", turn(page, "Turn 242:"));
	});
	await surface("thread-switch-warm", async () => {
		await open("Long thread (5,000", turn(page, "Turn 242:"));
		return open("Zebra short", turn(page, "Zebra short thread"));
	});
	await surface("settings", async () => {
		await home();
		const link = page.locator('a[href^="/settings"]').first();
		await expect(link).toBeVisible();
		return time(() => link.click(), page.getByTestId("settings-frame"));
	});

	const dir = repo();
	await page.goto("/settings?tab=projects&add=1");
	await page.getByTestId("add-project-source").fill(dir);
	await page.getByTestId("add-project-submit").click();
	await expect(page.getByTestId("project-page")).toBeVisible();
	await page.getByTestId("project-go-new").click();
	await page.getByTestId("composer-input").fill("baseline files");
	await page.getByTestId("composer-send").click();
	await expect(page).toHaveURL(/\/threads\//, { timeout: 30_000 });
	const thread = page.url();
	const threadId = new URL(thread).pathname.split("/").pop() ?? "";
	// Changes shows the thread's own folder, so edit the file there.
	await page.waitForTimeout(5000);
	const found = new Set<string>();
	const walk = (v: unknown): void => {
		if (typeof v === "string" && existsSync(join(v, "app.ts"))) found.add(v);
		else if (v && typeof v === "object") Object.values(v).forEach(walk);
	};
	for (const url of [`/api${threadPath(threadId)}`, `/api${threadPath(threadId)}/workspaces`]) {
		const res = await page.request.get(url);
		if (res.ok()) walk(await res.json());
	}
	for (const d of found) writeFileSync(join(d, "app.ts"), readFileSync(join(d, "app.ts"), "utf8").replace(/const v10 = \d+;/, "const v10 = 1000;"));
	results.diffFolders = `${found.size} thread folder(s) edited`;
	// Daily keeps a pane behind the plus menu until it is opened once.
	const pane = async (tab: string, menu: string) => {
		const at = page.getByTestId(`panel-tab-${tab}`);
		if (await at.isVisible()) return at.click();
		await page.getByTestId("panel-plus").click();
		await page.getByTestId(menu).click();
	};
	const panel = async () => {
		await page.goto(thread);
		await expect(page.getByTestId("composer-input")).toBeVisible({ timeout: 30_000 });
		if (!(await page.getByTestId("thread-panel").isVisible())) await page.getByTestId("panel-toggle").click();
		await pane("files", "menu-paneFiles");
		await page.getByTestId("files-mode-all").click();
		trackRequests(page);
		await settled(page);
	};
	const file = (name: string) => page.locator(`[role=treeitem][data-item-path="${name}"]`).first();
	const view = page.locator("body");
	// The Changes pane lists files closed; the timed action opens one.
	await surface("diff", async () => {
		await page.goto(thread);
		await expect(page.getByTestId("composer-input")).toBeVisible({ timeout: 30_000 });
		if (!(await page.getByTestId("thread-panel").isVisible())) await page.getByTestId("panel-toggle").click();
		await pane("changes", "menu-paneChanges");
		const row = page.getByTestId("thread-panel").getByRole("treeitem", { name: "app.ts" }).filter({ visible: true }).first();
		await expect(row).toBeVisible();
		trackRequests(page);
		await settled(page);
		return time(() => row.click(), view.locator("[data-line]").filter({ hasText: "v10 = 1000", visible: true }).first());
	});
	await surface("file-html", async () => {
		await panel();
		return time(() => file("page.html").click(), view.locator("iframe, [data-testid=file-view-code]").filter({ visible: true }).first());
	});
	await surface("file-image-placeholder", async () => {
		await panel();
		return time(() => file("pic.png").click(), page.getByTestId("thread-panel").getByText("Binary file").filter({ visible: true }).first());
	});
	await page.screenshot({ path: join(OUT, "opening-last.png") });
});
