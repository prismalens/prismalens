// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { expect, type Page } from "@playwright/test";

/** An incident with no run, made through the API and opened on its new conversation. */
export async function createIncidentByHand(
	page: Page,
	title: string,
): Promise<void> {
	const created = await page.request.post("/api/incidents", {
		data: { title },
	});
	expect(created.ok(), await created.text()).toBe(true);
	const { id } = (await created.json()) as { id: string };
	await page.goto(`/incidents/${id}/conversation`);
	await expect(page.getByTestId("crumb-view")).toHaveText("New conversation", {
		timeout: 15_000,
	});
}
