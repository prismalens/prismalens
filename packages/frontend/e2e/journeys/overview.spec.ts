// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:services

import { expect } from "@playwright/test";
import { test } from "../steps/fixtures";
import { ensureService, visit } from "../steps/product";

test.describe("Service metrics", {
	tag: "@reset-data",
}, () => {
	test.beforeEach(async ({ page, agents }) => {
		await page.request.post("/api/settings/danger/reset-data", {
			data: { confirmation: "RESET" },
		});
		await page.request.put("/api/settings/telemetry", {
			data: { choice: "off" },
		});
		agents.install(["claude-agent-acp"], "claude");
		await page.request.post("/api/settings/harness/check", {
			data: { id: "claude-code" },
		});
		await page.request.patch("/api/settings/harness", {
			data: { harness: "claude-code" },
		});
	});
	test("service page: metric edit updates config.metric", async ({
		page,
		unique,
	}) => {
		test.setTimeout(60_000);
		const svcName = unique("metric-svc");
		const svcId = await ensureService(page, {
			name: svcName,
			displayName: "Metric Test Service",
		});

		let savedConfig: Record<string, unknown> | null = null;
		const connId = "c0000000-0000-4000-8000-000000000001";

		await page.route(
			new RegExp(`/api/integrations/service/${svcId}(\\?.*)?$`),
			(route) =>
				route.fulfill({
					json: [
						{
							connectionId: connId,
							connectionName: "Prometheus Main",
							templateId: "prometheus",
							templateName: "Prometheus",
							category: "observability",
							status: "ACTIVE",
							isGlobal: true,
							hasOverride: !!savedConfig,
							overrideId: savedConfig
								? "o0000000-0000-4000-8000-000000000001"
								: undefined,
							globalConfig: null,
							serviceConfig: savedConfig,
							effectiveConfig: savedConfig,
						},
					],
				}),
		);

		await page.route(
			/\/api\/integrations\/service-integrations/,
			async (route) => {
				const body = route.request().postDataJSON() as {
					config?: Record<string, unknown>;
				};
				savedConfig = body.config ?? null;
				await route.fulfill({
					json: {
						id: "o0000000-0000-4000-8000-000000000001",
						serviceId: svcId,
						connectionId: connId,
						config: savedConfig,
					},
				});
			},
		);

		await visit(page, `/services/${svcId}`);

		// Map the connection, then edit its impact metric in place (#848)
		await page.getByTestId("mapping-add").click();
		const editBtn = page.getByRole("button", {
			name: "Edit the mapping of Prometheus Main",
		});
		await expect(editBtn).toBeVisible();
		await editBtn.click();

		const metricInput = page.getByTestId("service-metric-input");
		await expect(metricInput).toBeVisible();
		await metricInput.fill("http_requests_total");
		await page.getByRole("button", { name: "Save" }).click();

		await expect
			.poll(() => savedConfig)
			.toEqual({ metric: "http_requests_total" });
	});
});
