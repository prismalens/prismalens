// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:settings

import { expect } from "@playwright/test";
import { SETTINGS_SECTIONS } from "../../src/components/settings/settings-sections";
import { test } from "../steps/fixtures";
import { settled } from "./settled";
import { textFaults } from "./text-faults";

const PINNED =
	"PRISMALENS_HARNESS decides which agent runs on this machine; unset it to let the choice here take effect.";

/** Every text run on the page in the warning or the danger colour. */
const warnings = () =>
	Array.from(document.querySelectorAll(".text-warn, .text-danger"))
		.flatMap((el) => {
			const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
			const runs: string[] = [];
			for (let n = walker.nextNode(); n; n = walker.nextNode())
				runs.push(n.textContent?.trim().replace(/\s+/g, " ") ?? "");
			return runs;
		})
		.filter(Boolean);

test("no Settings page cuts off a warning at 390 px, the pinned agent's included", async ({
	page,
}) => {
	await page.route("**/api/settings/harnesses", async (route) => {
		if (route.request().method() !== "GET") return route.fallback();
		const res = await route.fetch();
		const read = await res.json();
		await route.fulfill({
			response: res,
			json: {
				...read,
				selection: { ...read.selection, pinned: true, pinnedBy: "env" },
			},
		});
	});
	await page.setViewportSize({ width: 390, height: 844 });
	const cut: string[] = [];
	const opened: string[] = [];
	let pinned = 0;
	// A preview's page is hidden while it is off, so each is on for the walk.
	const previews = SETTINGS_SECTIONS.flatMap((s) => s.preview ?? []);
	const turn = async (on: boolean) => {
		for (const id of previews) {
			const res = await page.request.put(`/api/previews/${id}`, {
				data: { on },
			});
			if (!res.ok()) throw new Error(`preview ${id}: ${res.status()}`);
		}
	};
	try {
		await turn(true);
		for (const { tab, label } of SETTINGS_SECTIONS) {
			await page.goto(`/settings?tab=${tab}`);
			await page
				.getByTestId("settings-title")
				.filter({ hasText: label })
				.waitFor({ timeout: 15_000 });
			if (tab === "agent")
				await page
					.getByTestId("harness-pinned-notice")
					.waitFor({ timeout: 15_000 });
			await settled(page);
			const shown = await page.evaluate(warnings);
			pinned += shown.filter((text) => text === PINNED).length;
			for (const f of await page.evaluate(textFaults))
				if (shown.includes(f.text)) cut.push(`${tab}: ${f.text}`);
			opened.push(tab);
		}
	} finally {
		// The worker's stack is shared.
		await turn(false);
	}
	expect(opened).toEqual(SETTINGS_SECTIONS.map((s) => s.tab));
	expect(pinned).toBe(1);
	expect(cut).toEqual([]);
});
