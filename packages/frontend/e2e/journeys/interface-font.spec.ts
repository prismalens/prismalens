// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:design

import { type CDPSession, expect } from "@playwright/test";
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
	const cdp = await page.context().newCDPSession(page);
	await cdp.send("DOM.enable");
	await cdp.send("CSS.enable");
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
