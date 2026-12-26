// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:settings

import { expect } from "@playwright/test";
import { SETTINGS_SECTIONS } from "../../src/components/settings/settings-sections";
import { test } from "../steps/fixtures";
import { settled } from "./settled";
import { textFaults } from "./text-faults";

const RISK =
	"Risk: nothing asks first; the agent can delete files, push and run any command as you.";

/** Every text run on the page in the warning or the danger colour. */
const warnings = () =>
	Array.from(document.querySelectorAll(".text-warn, .text-danger"))
		.flatMap((el) => {
			const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
			const runs: string[] = [];
			for (let n = walker.nextNode(); n; n = walker.nextNode())
				runs.push(n.textContent?.trim() ?? "");
			return runs;
		})
		.filter(Boolean);

test("no Settings page cuts off a warning at 390 px, Full access's risk included", async ({
	page,
}) => {
	await page.route("**/api/settings/harness", async (route) => {
		if (route.request().method() !== "GET") return route.fallback();
		const res = await route.fetch();
		const saved = await res.json();
		await route.fulfill({
			response: res,
			json: {
				...saved,
				accessLevels: { ...saved.accessLevels, "claude-code": "full-access" },
			},
		});
	});
	await page.setViewportSize({ width: 390, height: 844 });
	const cut: string[] = [];
	const opened: string[] = [];
	let risks = 0;
	for (const { tab, label } of SETTINGS_SECTIONS) {
		await page.goto(`/settings?tab=${tab}`);
		await page
			.getByTestId("settings-title")
			.filter({ hasText: label })
			.waitFor({ timeout: 15_000 });
		// The second is the row of the agent set to it, drawn once the agents load.
		if (tab === "permissions")
			await page.getByText(RISK).nth(1).waitFor({ timeout: 15_000 });
		await settled(page);
		const shown = await page.evaluate(warnings);
		risks += shown.filter((text) => text === RISK).length;
		for (const f of await page.evaluate(textFaults))
			if (shown.includes(f.text)) cut.push(`${tab}: ${f.text}`);
		opened.push(tab);
	}
	expect(opened).toEqual(SETTINGS_SECTIONS.map((s) => s.tab));
	expect(risks).toBe(2);
	expect(cut).toEqual([]);
});
