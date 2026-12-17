// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:core

import { rmSync } from "node:fs";
import { dirname } from "node:path";
import { expect, type Page } from "@playwright/test";
import { test } from "../steps/fixtures";
import {
	detail,
	LIVE,
	storedAlertCase,
	visit,
	waitForRun,
} from "../steps/product";
import { fixtureRepo, openMakeService } from "./fresh-workspace";

async function investigateAgain(page: Page) {
	// The loading header is replaced when the report arrives, closing an open menu.
	await expect(page.getByTestId("transcript-report")).toBeVisible();
	await page.getByTestId("header-more").click();
	await page.getByTestId("menu-investigateAgain").click();
}

/** Counts POSTs to `match` and holds the ones `hold` names until `release`. */
function holdPosts(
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
async function postedQuiet(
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

/** Delete any created service first so its repository link cascades before deleting the project. */
async function removeProject(page: Page, repoId: string, serviceName: string) {
	const listed = await page.request.get(
		`/api/services?search=${encodeURIComponent(serviceName)}&limit=100`,
	);
	expect(listed.ok(), await listed.text()).toBe(true);
	const { data } = (await listed.json()) as {
		data: { id: string; name: string }[];
	};
	const serviceDeletes = await Promise.all(
		data
			.filter((s) => s.name === serviceName)
			.map((s) => page.request.delete(`/api/services/${s.id}`)),
	);
	expect(
		serviceDeletes.map((r) => r.ok()),
		`service delete statuses: ${serviceDeletes.map((r) => r.status()).join(", ")}`,
	).toEqual(serviceDeletes.map(() => true));
	const deleted = await page.request.delete(`/api/repositories/${repoId}`);
	expect(deleted.ok(), await deleted.text()).toBe(true);
}

test.describe("action admission", () => {
	test("a reported incident's Investigate again from the header and then the palette sends one run request @behaviour:action#investigate-once", async ({
		page,
		unique,
	}) => {
		test.setTimeout(120_000);
		const made = await storedAlertCase(page, {
			name: unique("InvestigateOnce"),
			service: LIVE,
			session: "success",
		});
		const run = await waitForRun(
			page,
			made.id,
			(r) => r.status === "completed",
			"the reported run",
		);
		await visit(page, `/incidents/${made.id}/conversation?thread=${run.id}`);
		const held = holdPosts(
			page,
			(url) => url.pathname === `/api/incidents/${made.id}/investigate`,
			() => true,
		);
		await held.ready;
		const path = `/api/incidents/${made.id}/investigate`;
		await investigateAgain(page);
		await expect.poll(() => held.posts.length).toBe(1);
		expect(held.settled).toEqual([]);
		await page.getByTestId("incident-header").focus();
		await page.keyboard.press("Control+k");
		const paletteAgain = page.getByTestId(
			"palette-surface-action-investigateAgain",
		);
		await expect(paletteAgain).toBeVisible();
		await paletteAgain.scrollIntoViewIfNeeded();
		await paletteAgain.click({ force: true });
		const seen = await postedQuiet(held.posts, 2_000);
		expect(seen).toHaveLength(1);
		expect(seen).toEqual([path]);
		expect(held.settled).toEqual([]);
		held.release();
		await expect.poll(() => held.settled.slice()).toEqual([path]);
		expect(held.posts).toEqual([path]);
		await expect
			.poll(async () => (await detail(page, made.id)).investigations?.length)
			.toBe(2);
		await waitForRun(
			page,
			made.id,
			(r) => r.status === "completed",
			"the repeat run to finish",
		);
	});

	test("a second incident's Investigate again proceeds while the first incident's run is held @behaviour:action#other-target", async ({
		page,
		unique,
	}) => {
		test.setTimeout(180_000);
		const first = await storedAlertCase(page, {
			name: unique("InvestigateHeld"),
			service: LIVE,
			session: "success",
		});
		const second = await storedAlertCase(page, {
			name: unique("InvestigateOther"),
			service: LIVE,
			session: "success",
		});
		const firstRun = await waitForRun(
			page,
			first.id,
			(r) => r.status === "completed",
			"the first reported run",
		);
		await waitForRun(
			page,
			second.id,
			(r) => r.status === "completed",
			"the second reported run",
		);
		const held = holdPosts(
			page,
			(url) => /\/api\/incidents\/[^/]+\/investigate$/.test(url.pathname),
			(url) => url.pathname === `/api/incidents/${first.id}/investigate`,
		);
		await held.ready;
		await visit(
			page,
			`/incidents/${first.id}/conversation?thread=${firstRun.id}`,
		);
		await investigateAgain(page);
		await expect.poll(() => held.posts.length).toBe(1);
		const other = await page.context().newPage();
		await visit(other, `/incidents/${second.id}/conversation`);
		await investigateAgain(other);
		await expect
			.poll(() => held.settled.slice())
			.toEqual([`/api/incidents/${second.id}/investigate`]);
		expect(held.posts).toEqual([
			`/api/incidents/${first.id}/investigate`,
			`/api/incidents/${second.id}/investigate`,
		]);
		await expect
			.poll(async () => (await detail(page, second.id)).investigations?.length)
			.toBe(2);
		expect((await detail(page, first.id)).investigations?.length).toBe(1);
		held.release();
		await expect
			.poll(async () => (await detail(page, first.id)).investigations?.length)
			.toBe(2);
		await waitForRun(
			page,
			first.id,
			(r) => r.status === "completed",
			"the repeat run to finish",
		);
		await waitForRun(
			page,
			second.id,
			(r) => r.status === "completed",
			"the repeat run to finish",
		);
	});

	test("Enter in the service name and a click on Make service send one create, and the button stays pending until it settles @behaviour:action#submit-once", async ({
		page,
	}) => {
		const dir = fixtureRepo("submit-once");
		let aborted = false;
		let releaseCreate: () => void = () => {};
		try {
			const added = await page.request.post("/api/repositories/source", {
				data: { source: dir },
			});
			expect(added.ok(), await added.text()).toBe(true);
			const repo = (await added.json()) as { id: string; fullName: string };
			try {
				const form = await openMakeService(page, repo.fullName);
				const name = form.getByTestId("make-service-name");
				const submit = form.getByTestId("make-service-submit");
				await name.fill("checkout-api");
				let creates = 0;
				const gate = new Promise<void>((resolve) => {
					releaseCreate = resolve;
				});
				await page.route(
					(url) => url.pathname === "/api/services",
					async (route) => {
						if (route.request().method() !== "POST") return route.fallback();
						creates += 1;
						await gate;
						if (aborted) return route.abort();
						await route.fallback();
					},
				);
				await submit.click();
				await expect.poll(() => creates).toBe(1);
				await expect(submit).toBeDisabled();
				await expect(name).toHaveJSProperty("readOnly", true);
				await name.press("Enter");
				expect(creates).toBe(1);
				releaseCreate();
				await expect
					.poll(async () => {
						const listed = await page.request.get("/api/services?limit=100");
						const body = (await listed.json()) as { data: { name: string }[] };
						return body.data.some((s) => s.name === "checkout-api");
					})
					.toBe(true);
				await expect(form).toBeHidden();
				expect(creates).toBe(1);
			} finally {
				aborted = true;
				releaseCreate();
				await page.unrouteAll({ behavior: "ignoreErrors" });
				await removeProject(page, repo.id, "checkout-api");
			}
		} finally {
			rmSync(dirname(dir), { recursive: true, force: true });
		}
	});

	// Regression guard: main already sends one create and a second link after a
	// failed link (MakeService keeps the created id). This journey holds that.
	test("a failed link then retry sends one create and two link requests @behaviour:action#link-retry", async ({
		page,
	}) => {
		const dir = fixtureRepo("link-retry");
		try {
			const added = await page.request.post("/api/repositories/source", {
				data: { source: dir },
			});
			expect(added.ok(), await added.text()).toBe(true);
			const repo = (await added.json()) as { id: string; fullName: string };
			const serviceName = `link-retry-${Date.now()}`;
			try {
				const form = await openMakeService(page, repo.fullName);
				let creates = 0;
				let links = 0;
				await page.route(
					(url) => url.pathname === "/api/services",
					async (route) => {
						if (route.request().method() === "POST") creates += 1;
						await route.fallback();
					},
				);
				await page.route(
					(url) => url.pathname === `/api/repositories/${repo.id}/link`,
					async (route) => {
						if (route.request().method() !== "POST") return route.fallback();
						links += 1;
						if (links === 1)
							await route.fulfill({
								status: 500,
								contentType: "application/json",
								body: JSON.stringify({ message: "link failed" }),
							});
						else await route.fallback();
					},
				);
				await form.getByTestId("make-service-name").fill(serviceName);
				await form.getByTestId("make-service-submit").click();
				await expect(form.getByRole("alert")).toHaveText("link failed");
				expect(creates).toBe(1);
				expect(links).toBe(1);
				await form.getByTestId("make-service-submit").click();
				await expect(form).toBeHidden();
				expect(creates).toBe(1);
				expect(links).toBe(2);
			} finally {
				await page.unrouteAll({ behavior: "ignoreErrors" });
				await removeProject(page, repo.id, serviceName);
			}
		} finally {
			rmSync(dirname(dir), { recursive: true, force: true });
		}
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
