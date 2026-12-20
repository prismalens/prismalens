// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:core

import { expect, type Page } from "@playwright/test";
import { test } from "../steps/fixtures";
import { visit } from "../steps/product";

function _holdPosts(
	page: Page,
	match: (url: URL) => boolean,
	hold: (url: URL) => boolean,
) {
	const posts: string[] = [];
	const settled: string[] = [];
	let releaseHeld: () => void = () => {};
	const gate = new Promise<void>((resolve) => {
		releaseHeld = resolve;
	});
	const ready = page.context().route(
		(url) => match(url),
		async (route) => {
			if (route.request().method() !== "POST") return route.fallback();
			const url = new URL(route.request().url());
			posts.push(url.pathname);
			if (hold(url)) await gate;
			await route.fallback();
			settled.push(url.pathname);
		},
	);
	return { posts, settled, release: () => releaseHeld(), ready };
}

/**
 * A second POST is counted as soon as it is seen. If none arrives, the list is
 * copied after `quietMs`, so an unguarded second activation fails the count.
 */
async function _postedQuiet(
	posts: string[],
	quietMs: number,
): Promise<string[]> {
	const start = posts.length;
	const deadline = Date.now() + quietMs;
	while (Date.now() < deadline) {
		if (posts.length !== start) return posts.slice();
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
	return posts.slice();
}

test.describe("action admission", () => {
	test("two submits of a new instance's name in one turn send one create, and the form stays pending until it settles @behaviour:action#submit-once", async ({
		page,
		agents,
	}) => {
		agents.install(["claude-agent-acp", "claude"], "claude");
		let creates = 0;
		const sent: unknown[] = [];
		let releaseCreate: () => void = () => {};
		const gate = new Promise<void>((resolve) => {
			releaseCreate = resolve;
		});
		// The create is answered here: an instance has no delete, and the stack is shared.
		await page.route(
			(url) => url.pathname === "/api/settings/agent-instances",
			async (route) => {
				if (route.request().method() !== "POST") return route.fallback();
				creates += 1;
				sent.push(route.request().postDataJSON());
				await gate;
				await route.fulfill({
					json: {
						id: "claude-code-work",
						harness: "claude-code",
						label: "Work",
						home: "/tmp/claude-code-work",
						checked: null,
					},
				});
			},
		);
		await visit(page, "/settings?tab=agent&agent=claude-code");
		const name = page.getByTestId("agent-instance-label");
		const submit = page.getByTestId("agent-instance-create");
		await name.fill("Work");
		await expect(submit).toBeEnabled();
		await name.evaluate((el) => {
			const form = (el as HTMLInputElement).form;
			form?.requestSubmit();
			form?.requestSubmit();
		});
		await expect.poll(() => creates).toBe(1);
		await expect(submit).toBeDisabled();
		await expect(name).toBeDisabled();
		releaseCreate();
		await expect(name).toBeEnabled();
		await expect(name).toHaveValue("");
		expect(creates).toBe(1);
		expect(sent).toEqual([{ harness: "claude-code", label: "Work" }]);
	});

	test("Test stays pending and the saved status stays Not tested yet until the connections re-read lands @behaviour:action#refreshes @behaviour:action#saved-status", async ({
		page,
		alertmanager,
	}) => {
		const label = `Untested ${Date.now()}`;
		const saved = await page.request.post("/api/sources/connect", {
			data: {
				type: "alertmanager",
				url: alertmanager.url,
				credential: { kind: "none" },
				label,
				saveUntested: true,
			},
		});
		expect(saved.ok(), await saved.text()).toBe(true);
		await visit(page, "/settings");
		await page.getByTestId("settings-nav-sources").click();
		const row = page.getByTestId("source-row").filter({ hasText: label });
		await expect(row.getByTestId("source-state")).toHaveText("Not tested yet");
		await row.getByRole("button").first().click();
		const button = row.getByTestId("source-test-saved");
		await expect(button).toBeEnabled();
		let posts = 0;
		const rereads: string[] = [];
		let releaseReads: () => void = () => {};
		const reads = new Promise<void>((resolve) => {
			releaseReads = resolve;
		});
		await page.route(
			(url) => url.pathname.startsWith("/api/"),
			async (route) => {
				const url = new URL(route.request().url());
				const method = route.request().method();
				const testing = method === "POST" && url.pathname.endsWith("/test");
				const reread =
					method === "GET" &&
					(url.pathname.includes("/sources") ||
						url.pathname.includes("/connections"));
				if (testing) posts += 1;
				if (reread) {
					rereads.push(`${method} ${url.pathname}`);
					await reads;
				}
				await route.fallback();
			},
		);
		await button.click();
		await expect(button).toBeDisabled();
		await expect(button).toHaveAttribute("aria-busy", "true");
		await expect(button).toHaveAttribute("data-pending", "true");
		await expect(row.getByTestId("source-state")).toHaveText("Not tested yet");
		expect(posts).toBe(1);
		await expect
			.poll(() => rereads.slice().sort())
			.toEqual(["GET /api/integrations/connections", "GET /api/sources"]);
		releaseReads();
		await expect(row.getByTestId("source-state")).toHaveText("Connected");
		await expect(button).toBeEnabled();
		await expect(button).not.toHaveAttribute("data-pending");
		expect(posts).toBe(1);
	});
});
