// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:thread

import { expect } from "@playwright/test";
import { test } from "../steps/fixtures";

test("phone context control retains its accessible Keep name", async ({
	page,
}) => {
	await page.setViewportSize({ width: 390, height: 844 });
	const made = await page.request.post("/api/incidents", {
		data: { title: "Context control accessibility", tags: ["chat"] },
	});
	expect(made.ok(), await made.text()).toBe(true);
	const { id } = (await made.json()) as { id: string };
	const started = await page.request.post(`/api/incidents/${id}/chat`, {
		data: {
			text: "Investigate latency fake-session:compact",
			harness: "claude-code",
		},
	});
	expect(started.ok(), await started.text()).toBe(true);
	const { investigationId } = (await started.json()) as {
		investigationId: string;
	};
	await page.goto(`/threads/${investigationId}`);
	const control = page.getByTestId("context-control");
	await expect(control).toBeVisible({ timeout: 45_000 });
	const named = page.getByRole("button", { name: /Keep/ });
	await expect(named).toHaveCount(1);
	await expect(named).toHaveAttribute("data-testid", "context-control");
	const word = control.locator("span", { hasText: /^Keep$/ });
	await expect(word).toHaveClass(/sr-only/);
	await expect(word).toHaveCSS("position", "absolute");
	await expect(word).toHaveCSS("width", "1px");
});
