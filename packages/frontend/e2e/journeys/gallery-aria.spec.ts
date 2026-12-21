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
 * Every gallery state as an ARIA snapshot (e2e/aria/<id>.aria.yml), the text form
 * `pnpm registry inspect` points at; a changed word, role or name fails here. The
 * clock, zone and locale are fixed so relative times read the same on every run.
 * `pnpm --filter @prismalens/frontend exec playwright test gallery-aria --update-snapshots`
 * rewrites them. With DESIGN_SHOTS=1 it also writes a PNG per state for the CI artifact.
 * A fixture whose `{ id, title }` reads as a state names its id with `fixtureId`.
 */
const NOW = new Date("2026-12-01T12:00:00Z");
const SHOTS = process.env.DESIGN_SHOTS
	? resolve(process.env.DESIGN_SHOTS_DIR ?? "design-shots", "states")
	: null;
// The gallery has finished drawing before any check; a missing snapshot waits this out once.
const SNAPSHOT_MS = 2_000;
const ids = (manifestText as { gallery: string[] }).gallery;

test.use({ timezoneId: "UTC", locale: "en-US" });

const stateBox = (page: Page, id: string) =>
	page
		.locator(`[data-kit-state="${id}"], [data-gallery-state="${id}"]`)
		.first();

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

test("every gallery state matches its ARIA snapshot, and every status word drawn is on the list", async ({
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
	if (SHOTS) mkdirSync(SHOTS, { recursive: true });
	for (const id of ids) {
		const box = stateBox(page, id);
		await box.scrollIntoViewIfNeeded({ timeout: 10_000 });
		await expect.soft(box).toMatchAriaSnapshot({
			name: `${id}.aria.yml`,
			timeout: SNAPSHOT_MS,
		});
		if (SHOTS)
			await box.screenshot({
				path: join(SHOTS, `${id}.png`),
				animations: "disabled",
			});
	}
	expect(drift(await statusWords(page))).toEqual([]);
});
