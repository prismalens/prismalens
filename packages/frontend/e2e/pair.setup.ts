// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Pairs the suite's browser the way the host's own browser pairs: an
 * operator link from `pl pair --operator` on the workspace a stack runs on,
 * opened on the /pair page, which redeems it with no click. The cookie it
 * leaves is the storage state every journey on that stack starts from. One
 * pairing per stack, since each worker has its own (playwright.config.ts).
 */

import { execSync } from "node:child_process";
import { join } from "node:path";
import { expect, test as setup } from "@playwright/test";
import { HARNESS_IDS, HARNESS_REGISTRY } from "@prismalens/config/harness";
import type { Stack } from "./stacks";
import { setFirstRunDone } from "./steps/product";

const stacks = JSON.parse(process.env.PRISMALENS_E2E_STACKS ?? "[]") as Stack[];

for (const stack of stacks) {
	setup(
		`pair this browser as the host of stack ${stack.index}`,
		// e2e/server-warnings.ts reads this stack's log for the test, not its worker's.
		{ annotation: { type: "stack", description: String(stack.index) } },
		async ({ browser }) => {
			setup.setTimeout(120_000);
			const context = await browser.newContext({ baseURL: stack.frontendURL });
			const page = await context.newPage();

			// A cold Vite optimises dependencies on the first page load and may reload
			// it; that reload must not land on /pair, which drops the one-time token.
			await page.goto("/");
			await page.waitForLoadState("networkidle");

			// One command string, the workspace in the env `pl pair` reads: an args
			// array with shell: true is DEP0190, and pnpm is a .cmd shim on Windows.
			const out = execSync(
				"pnpm --silent --filter prismalens dev pair --operator",
				{
					encoding: "utf8",
					env: { ...process.env, PRISMALENS_HOME: stack.workspaceDir },
				},
			);
			const token = out.match(/\/pair#([^\s#]+)/)?.[1];
			expect(token, `no pairing link in:\n${out}`).toBeTruthy();

			await page.goto(`/pair#${token}`);
			await page.waitForURL(/\/(new|incidents|welcome)/);
			// The usage strip sits above the board and lands after it, moving every
			// card under a drag; telemetry-consent.spec serves its own choices.
			const choice = await page.request.put("/api/settings/telemetry", {
				data: { choice: "off" },
			});
			expect(choice.ok(), await choice.text()).toBe(true);
			// Journeys start past first run's one-time screen; first-run.spec brings it back (#1239).
			await setFirstRunDone(page, true, `http://localhost:${stack.apiPort}`);
			// The fake adapters are on PATH; a run takes them only when opted in.
			const ownAdapter = Object.fromEntries(
				HARNESS_IDS.filter((id) => HARNESS_REGISTRY[id].adapterPackage).map(
					(id) => [id, true],
				),
			);
			const own = await page.request.patch("/api/settings/harness", {
				data: { ownAdapter },
			});
			expect(own.ok(), await own.text()).toBe(true);
			await context.storageState({
				path: join(stack.workspaceDir, "paired-state.json"),
			});
			await context.close();
		},
	);
}
