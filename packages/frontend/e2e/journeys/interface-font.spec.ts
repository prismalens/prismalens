// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:design

import { type CDPSession, expect, type Page } from "@playwright/test";
import { test } from "../steps/fixtures";
import { visit } from "../steps/product";

/** One word from each file the interface font ships as. */
const SAMPLES = {
	ascii: "Settings",
	accents: "éàüñ",
	cyrillic: "Привет",
	"cyrillic-ext": "ҒҚӨ",
	greek: "αβγδ",
	vietnamese: "ạảấầ",
	"latin-ext": "ąćęł",
};
const WEIGHTS = [400, 500, 600];
const PLEX = "IBM Plex Sans (app)";

/** A session that can read which fonts a node was drawn with. */
async function fontSession(page: Page) {
	const cdp = await page.context().newCDPSession(page);
	await cdp.send("DOM.enable");
	await cdp.send("CSS.enable");
	return cdp;
}

/**
 * The fonts the browser drew `selector`'s glyphs with. `document.fonts` can't tell: it calls a
 * face loaded even when text falls past it. Windows names Plex's weight, Linux its default one.
 */
async function paintedFonts(cdp: CDPSession, selector: string) {
	const { root } = await cdp.send("DOM.getDocument");
	const { nodeId } = await cdp.send("DOM.querySelector", {
		nodeId: root.nodeId,
		selector,
	});
	const { fonts } = await cdp.send("CSS.getPlatformFontsForNode", { nodeId });
	return fonts
		.map((f) => {
			const name = f.postScriptName.replace(
				/^IBM-?Plex-?Sans(-\w+)?$/,
				"IBM Plex Sans",
			);
			return `${name} (${f.isCustomFont ? "app" : "system"})`;
		})
		.join(", ");
}

test("the app paints IBM Plex Sans at weights 400, 500 and 600 in every script it ships", async ({
	page,
}) => {
	await visit(page, "/new");
	await expect(page.getByTestId("composer-input")).toBeVisible();
	const cdp = await fontSession(page);
	const probes = Object.entries(SAMPLES).flatMap(([script, text]) =>
		WEIGHTS.map((weight) => ({ id: `font-${script}-${weight}`, text, weight })),
	);
	await page.evaluate((all) => {
		for (const { id, text, weight } of all) {
			const probe = document.createElement("p");
			probe.id = id;
			probe.style.cssText = `font-size: 100px; font-weight: ${weight}; width: max-content`;
			probe.textContent = text;
			document.body.append(probe);
		}
	}, probes);

	const painted = async () => {
		const fonts: Record<string, string> = {
			heading: await paintedFonts(cdp, '[data-testid="home"] h2'),
		};
		for (const { id } of probes) fonts[id] = await paintedFonts(cdp, `#${id}`);
		return fonts;
	};
	// The faces load once the page is idle, so the first reads can see the fallback.
	await expect.poll(painted).toEqual({
		heading: PLEX,
		...Object.fromEntries(probes.map((p) => [p.id, PLEX])),
	});

	// Plex's letters widen with each weight; a weight drawn with another's shapes would not.
	const notWider = await page.evaluate((all) => {
		const width = (id: string) =>
			document.getElementById(id)?.getBoundingClientRect().width ?? 0;
		return all
			.filter((p, i) => p.weight > 400 && width(p.id) <= width(all[i - 1].id))
			.map((p) => p.id);
	}, probes);
	expect(notWider).toEqual([]);
});

test("a Settings page paints its headings and labels in IBM Plex Sans", async ({
	page,
}) => {
	await page.goto("/settings?tab=general");
	const frame = '[data-testid="settings-frame"]';
	await expect(page.locator(`${frame} h2`).first()).toBeVisible();
	await expect(page.locator(`${frame} h3`).first()).toBeVisible();
	const cdp = await fontSession(page);
	// The page can redraw a heading while its settings load, between finding it and reading it.
	await expect(async () => {
		expect({
			h2: await paintedFonts(cdp, `${frame} h2`),
			h3: await paintedFonts(cdp, `${frame} h3`),
			current: await paintedFonts(cdp, '[data-testid="settings-nav-general"]'),
			body: await paintedFonts(cdp, '[data-testid="settings-nav-models"]'),
		}).toEqual({
			h2: PLEX,
			h3: PLEX,
			current: PLEX,
			body: PLEX,
		});
	}).toPass({ timeout: 15_000 });
});
