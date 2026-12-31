// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:design

import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, type Page } from "@playwright/test";
import manifestText from "../../src/registry/registry.manifest.json" with {
	type: "json",
};
import { drift, type StatusVocab } from "../../src/registry/status-words";
import { test } from "../steps/fixtures";
import { galleryComplete } from "../steps/gallery";
import { visit } from "../steps/product";

/**
 * Every gallery state the manifest names draws, and every status word drawn is on the
 * list. The clock, zone and locale are fixed so relative times read the same on every run.
 * With DESIGN_SHOTS=1 it also writes a PNG per state for the CI artifact.
 * A fixture whose `{ id, title }` reads as a state names its id with `fixtureId`.
 */
const NOW = new Date("2026-12-01T12:00:00Z");
const SHOTS = process.env.DESIGN_SHOTS
	? resolve(process.env.DESIGN_SHOTS_DIR ?? "design-shots", "states")
	: null;
const ids = (manifestText as { gallery: string[] }).gallery;

test.use({ timezoneId: "UTC", locale: "en-US" });

const stateBox = (page: Page, id: string) =>
	page
		.locator(`[data-kit-state="${id}"], [data-gallery-state="${id}"]`)
		.first();

/** The states that show only their title: nothing else inside has a visible size. */
const blankStates = (page: Page) =>
	page.locator("[data-kit-state], [data-gallery-state]").evaluateAll((els) =>
		els.flatMap((el) => {
			const box = el as HTMLElement;
			const [first, ...rest] = [...box.children];
			// A stage leads with a caption, a section with a heading; the wrapper itself never counts.
			const titled = first?.tagName === "SPAN" || first?.tagName === "H2";
			const content = titled ? rest : [...box.children];
			const drawn = content
				.flatMap((c) => [c, ...c.querySelectorAll("*")])
				.some((c) => {
					const r = c.getBoundingClientRect();
					return (
						r.width > 0 &&
						r.height > 0 &&
						c.checkVisibility({ visibilityProperty: true })
					);
				});
			return drawn
				? []
				: [box.dataset.kitState ?? box.dataset.galleryState ?? ""];
		}),
	);

/** Each word a kit Status draws, with the list it is checked against (`vocab`); a caption has none. */
const statusWords = (page: Page) =>
	page
		.locator("[data-status-word]")
		.evaluateAll((els) =>
			els.map(
				(el) =>
					[
						(el as HTMLElement).dataset.statusWord as StatusVocab,
						el.textContent ?? "",
					] as const,
			),
		);

test("every gallery state draws, and every status word drawn is on the list", async ({
	page,
}) => {
	test.setTimeout(120_000 + ids.length * 3_000);
	await page.clock.setFixedTime(NOW);
	await page.emulateMedia({ reducedMotion: "reduce" });
	await page.setViewportSize({ width: 1440, height: 900 });
	await visit(page, "/_design", "design-gallery");
	await galleryComplete(page);
	// The manifest's ids are what `inspect` names: each must draw, and each drawn state must be one.
	const drawn = await page
		.locator("[data-kit-state], [data-gallery-state]")
		.evaluateAll((els) =>
			els.map(
				(e) =>
					(e as HTMLElement).dataset.kitState ??
					(e as HTMLElement).dataset.galleryState ??
					"",
			),
		);
	expect({
		drawnNotRead: [...new Set(drawn)].filter((id) => !ids.includes(id)),
		readNotDrawn: ids.filter((id) => !drawn.includes(id)),
	}).toEqual({ drawnNotRead: [], readNotDrawn: [] });
	expect(await blankStates(page)).toEqual([]);
	if (SHOTS) {
		mkdirSync(SHOTS, { recursive: true });
		for (const id of ids) {
			const box = stateBox(page, id);
			await box.scrollIntoViewIfNeeded({ timeout: 10_000 });
			await box.screenshot({
				path: join(SHOTS, `${id}.png`),
				animations: "disabled",
			});
		}
	}
	expect(drift(await statusWords(page))).toEqual([]);
});
