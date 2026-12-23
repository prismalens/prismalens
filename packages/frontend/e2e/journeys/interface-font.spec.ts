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
const FACES = {
	400: "IBM-Plex-Sans",
	500: "IBM-Plex-Sans-Medium",
	600: "IBM-Plex-Sans-SemiBold",
};

/** A session that can read which fonts a node was drawn with. */
async function fontSession(page: Page) {
	const cdp = await page.context().newCDPSession(page);
	await cdp.send("DOM.enable");
	await cdp.send("CSS.enable");
	return cdp;
}

/**
 * The faces the browser drew `selector`'s glyphs with. `document.fonts` can't tell: it calls
 * a face loaded even when text falls past it to another font.
 */
async function paintedFaces(cdp: CDPSession, selector: string) {
	const { root } = await cdp.send("DOM.getDocument");
	const { nodeId } = await cdp.send("DOM.querySelector", {
		nodeId: root.nodeId,
		selector,
	});
	const { fonts } = await cdp.send("CSS.getPlatformFontsForNode", { nodeId });
	return fonts
		.map((f) => `${f.postScriptName} (${f.isCustomFont ? "app" : "system"})`)
		.join(", ");
}

test("the app paints IBM Plex Sans at weights 400, 500 and 600 in every script it ships", async ({
	page,
}) => {
	await visit(page, "/new");
	await expect(page.getByTestId("composer-input")).toBeVisible();
	const cdp = await fontSession(page);
	const probes = Object.entries(SAMPLES).flatMap(([script, text]) =>
		Object.entries(FACES).map(([weight, face]) => ({
			id: `font-${script}-${weight}`,
			text,
			weight,
			face,
		})),
	);
	await page.evaluate((all) => {
		for (const { id, text, weight } of all) {
			const probe = document.createElement("p");
			probe.id = id;
			probe.style.fontWeight = weight;
			probe.textContent = text;
			document.body.append(probe);
		}
	}, probes);

	const painted = async () => {
		const faces: Record<string, string> = {
			heading: await paintedFaces(cdp, '[data-testid="home"] h2'),
		};
		for (const { id } of probes) faces[id] = await paintedFaces(cdp, `#${id}`);
		return faces;
	};
	// The faces load once the page is idle, so the first reads can see the fallback.
	await expect.poll(painted).toEqual({
		heading: "IBM-Plex-Sans-SemiBold (app)",
		...Object.fromEntries(probes.map((p) => [p.id, `${p.face} (app)`])),
	});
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
			h2: await paintedFaces(cdp, `${frame} h2`),
			h3: await paintedFaces(cdp, `${frame} h3`),
			current: await paintedFaces(cdp, '[data-testid="settings-nav-general"]'),
			body: await paintedFaces(cdp, '[data-testid="settings-nav-models"]'),
		}).toEqual({
			h2: "IBM-Plex-Sans-SemiBold (app)",
			h3: "IBM-Plex-Sans-Medium (app)",
			current: "IBM-Plex-Sans-Medium (app)",
			body: "IBM-Plex-Sans (app)",
		});
	}).toPass({ timeout: 15_000 });
});
