// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:thread

import { expect, type Page } from "@playwright/test";
import { threadPath } from "@prismalens/contracts/thread-paths";
import { test } from "../steps/fixtures";
import { visit, waitFor } from "../steps/product";

const CUT_TURN_ID = "6f1d2c3b-4a5e-4f60-8a7b-9c0d1e2f3a4b";

async function createCompletedThread(
	page: Page,
	unique: (s: string) => string,
) {
	const res = await page.request.post("/api/threads", {
		data: {
			text: `${unique("ProviderSkip")} fake-session:echo`,
			subject: { kind: "none" },
		},
	});
	expect(res.status(), await res.text()).toBe(200);
	const { investigationId } = (await res.json()) as {
		investigationId: string;
	};
	await waitFor(async () => {
		const r = await page.request.get(`/api${threadPath(investigationId)}`);
		const body = (await r.json()) as { status: string };
		return body.status === "completed" ? body : undefined;
	}, "initial thread to complete");
	return investigationId;
}

async function routeCutThread(
	page: Page,
	threadId: string,
	cause: "provider" | "restart",
) {
	await page.route(
		(url) => url.pathname === `/api${threadPath(threadId)}`,
		async (route) => {
			if (route.request().method() !== "GET") return route.fallback();
			const res = await route.fetch();
			const body = (await res.json().catch(() => null)) as Record<
				string,
				unknown
			> | null;
			if (body) {
				body.status = "failed";
				body.endReason = "interrupted";
				body.error = "Not resumed: Provider refused the request.";
				body.cut = { turnId: CUT_TURN_ID, cause };
			}
			await route.fulfill({ response: res, json: body });
		},
	);
}

test.describe("L3-03: provider-refused skip choice and Undo (#1334)", () => {
	test("non-provider cut shows only Resume, while provider cut offers a secondary skip choice and Undo within 5s sends nothing", async ({
		page,
		unique,
	}) => {
		const threadId = await createCompletedThread(page, unique);
		const resumePosts: unknown[] = [];
		await page.route(
			(url) => url.pathname === `/api${threadPath(threadId)}/resume`,
			async (route) => {
				resumePosts.push(route.request().postDataJSON());
				await route.fulfill({
					status: 200,
					contentType: "application/json",
					body: "{}",
				});
			},
		);

		await routeCutThread(page, threadId, "restart");
		await visit(page, `/threads/${threadId}`);
		const dock = page.getByTestId("interrupted-dock");
		await expect(dock).toBeVisible({ timeout: 15_000 });
		await expect(page.getByTestId("interrupted-dock-resume")).toBeVisible();
		await expect(
			dock.locator('button:not([data-testid="interrupted-dock-resume"])'),
		).toHaveCount(0);

		await page.unroute((url) => url.pathname === `/api${threadPath(threadId)}`);
		await routeCutThread(page, threadId, "provider");
		await visit(page, `/threads/${threadId}`);
		await expect(dock).toBeVisible({ timeout: 15_000 });

		const skipButton = dock.locator(
			'button:not([data-testid="interrupted-dock-resume"])',
		);
		await expect(skipButton).toHaveCount(1);
		await skipButton.click();

		const undoButton = page.getByRole("button", { name: "Undo" });
		await expect(undoButton).toBeVisible();
		await undoButton.click();

		await page.waitForTimeout(5_200);
		expect(resumePosts).toEqual([]);
	});
});
