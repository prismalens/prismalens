// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "@playwright/test";

export function hostSecret() {
	const workspace = process.env.PRISMALENS_E2E_WORKSPACE_DIR;
	if (!workspace) throw new Error("The helper needs its own test workspace");
	return readFileSync(join(workspace, "secrets", "auth.secret"), "utf8").trim();
}

export async function emptySchedules(
	page: Page,
	canEdit: boolean,
): Promise<void> {
	await page.route(/\/api\/schedules(\?.*)?$/, async (route) => {
		if (route.request().method() !== "GET") return route.fallback();
		return route.fulfill({
			status: 200,
			contentType: "application/json",
			body: JSON.stringify({
				schedules: [],
				inThreads: [],
				canEdit,
				hostName: "localhost",
			}),
		});
	});
}
