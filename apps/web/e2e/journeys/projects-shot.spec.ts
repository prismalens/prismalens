// Areas (#1419): @area:projects
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { test } from "../steps/fixtures";

const dir = process.env.WEBSHOT_DIR ?? "design-shots";
const git = (cwd: string, ...a: string[]) =>
	execFileSync("git", ["-c", "user.name=Ada", "-c", "user.email=ada@example.com", ...a], { cwd });

async function add(page: Page, path: string) {
	await page.goto("/settings?tab=projects&add=1");
	const d = page.getByTestId("add-project-dialog");
	await d.getByTestId("add-project-source").fill(path);
	await expect(d.getByTestId("add-project-submit")).toBeEnabled({ timeout: 15_000 });
	await page.waitForTimeout(800);
}

test("WEBSHOT projects", async ({ page, baseURL }) => {
	test.setTimeout(240_000);
	await page.context().addCookies([{ name: "prismalens-theme", value: "dark", url: `${new URL(baseURL ?? "").origin}/` }]);
	const root = mkdtempSync(join(tmpdir(), "work-"));
	for (const d of ["notes", "storefront", "old-site", "shop/api"]) mkdirSync(join(root, d), { recursive: true });
	for (const r of ["storefront", "shop", "old-site"]) {
		const at = join(root, r);
		git(at, "init", "-q", "-b", "main");
		writeFileSync(join(at, "README.md"), "x");
		git(at, "add", "-A");
		git(at, "commit", "-qm", "first");
	}
	git(join(root, "storefront"), "remote", "add", "origin", "https://github.com/northwind/storefront.git");
	const sizes = [[1280, 900], [390, 844]] as const;
	const both = async (name: string, ready: () => Promise<unknown>) => {
		for (const [width, height] of sizes) {
			await page.setViewportSize({ width, height });
			await ready();
			await page.evaluate(() => document.fonts.ready);
			await page.waitForTimeout(800);
			await page.screenshot({ path: `${dir}/projects-${name}-${width}-dark.png` });
		}
		await page.setViewportSize({ width: 1280, height: 900 });
	};
	await add(page, join(root, "storefront"));
	await both("add", async () => {});
	let home = "";
	for (const p of ["storefront", "notes", "old-site", "shop/api"]) {
		await add(page, join(root, p));
		await page.getByTestId("add-project-submit").click();
		await expect(page.getByTestId("project-page")).toBeVisible({ timeout: 20_000 });
		if (p === "storefront") home = page.url();
	}
	rmSync(join(root, "old-site"), { recursive: true });
	await both("page", async () => {
		await page.goto(home);
		await expect(page.getByTestId("project-page")).toBeVisible();
	});
	await both("list", async () => {
		await page.goto("/settings?tab=projects");
		await expect(page.getByTestId("project-row").first()).toBeVisible();
	});
});
