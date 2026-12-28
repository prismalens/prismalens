// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:design

/**
 * No words cut off with no way to read them (UIQ1): every gallery state and the kit's open
 * states at 375, 768 and 1280, plain and in stress mode (`?stress=1`, pseudo-localised),
 * held to `text-faults.ratchet.json`, which only shrinks. Long explanations are held at none.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { pseudo } from "../../src/design/pseudo-loc";
import { test } from "../steps/fixtures";
import { galleryComplete, motionDone } from "../steps/gallery";
import { visit } from "../steps/product";
import { walkOpenStates } from "./gallery-walk";
import {
	judgeLongText,
	LONG_TEXT_EXCEPTIONS,
	type LongText,
	longText,
	longTextLine,
} from "./long-text";
import {
	countFaults,
	ratchetBreaks,
	type TextFault,
	textFaults,
} from "./text-faults";

const RATCHET = join(import.meta.dirname, "..", "text-faults.ratchet.json");
const PASSES = [
	{ width: 375, stress: false },
	{ width: 768, stress: false },
	{ width: 1280, stress: false },
	{ width: 375, stress: true },
	{ width: 1280, stress: true },
];

// Snapshotting the full gallery on every step can exhaust the five passes' time budget.
test.use({
	trace: { mode: "retain-on-failure", screenshots: false, snapshots: false },
});

async function measure(page: Page) {
	const seen: Record<string, number> = {};
	const examples: string[] = [];
	for (const { width, stress } of PASSES) {
		const mode = `${width}${stress ? "-stress" : ""}`;
		// Keyed by pass, not checkpoint: which open state first shows a fault varies run to run.
		const shown = new Map<string, TextFault>();
		const at = async (key: string) => {
			await motionDone(page);
			const id = (f: TextFault) => `${f.kind}|${f.where}|${f.text}`;
			const faults = (await page.evaluate(textFaults)).filter(
				(f) => !shown.has(id(f)),
			);
			for (const f of faults) shown.set(id(f), f);
			for (const f of faults.slice(0, 3))
				examples.push(
					`${mode}|${key}|${f.kind}|${f.where}: "${f.text.slice(0, 60)}"`,
				);
		};
		await page.setViewportSize({ width, height: 900 });
		await visit(page, `/_design${stress ? "?stress=1" : ""}`, "design-gallery");
		await galleryComplete(page);
		await at("load");
		await walkOpenStates(page, (key) => at(key), {
			wide: width >= 1280,
			hints: false,
			say: stress ? pseudo : undefined,
		});
		Object.assign(seen, countFaults(mode, [...shown.values()]));
	}
	return { seen, examples };
}

test("no gallery state cuts words off past the ratchet", async ({
	page,
}, info) => {
	// Font metrics decide every cut, so the ratchet is held on the CI's Linux Chromium only.
	test.skip(
		process.platform !== "linux",
		"the ratchet is measured on Linux fonts",
	);
	test.setTimeout(240_000);
	page.setDefaultTimeout(8_000);
	// The gallery's running timers count from fixed dates, so on the real clock they gain digits and cut more.
	await page.clock.setFixedTime(new Date("2026-12-16T12:00:00Z"));
	const { seen, examples } = await measure(page);
	await info.attach("text-faults.json", {
		body: JSON.stringify(seen, null, "\t"),
		contentType: "application/json",
	});
	if (process.env.UPDATE_TEXT_FAULTS === "1")
		writeFileSync(RATCHET, `${JSON.stringify(seen, null, "\t")}\n`);
	const allowed = JSON.parse(readFileSync(RATCHET, "utf8"));
	const { over, under } = ratchetBreaks(seen, allowed);
	// Fewer is reported, not failed: a fault seen in one run can miss the next by a frame.
	if (under.length)
		info.annotations.push({
			type: "lower text-faults.ratchet.json (UPDATE_TEXT_FAULTS=1)",
			description: under.join("; "),
		});
	expect(
		over,
		`New cut text (fix it, or use kit Text): ${examples.slice(0, 30).join("; ")}`,
	).toEqual([]);
});

test("no gallery state explains past one sentence or 90 characters", async ({
	page,
}) => {
	test.setTimeout(120_000);
	page.setDefaultTimeout(8_000);
	await page.clock.setFixedTime(new Date("2026-12-16T12:00:00Z"));
	const seen = new Map<string, LongText>();
	const at = async () => {
		for (const f of await page.evaluate(longText))
			if (!seen.has(f.text)) seen.set(f.text, f);
	};
	await page.setViewportSize({ width: 1280, height: 900 });
	await visit(page, "/_design", "design-gallery");
	await galleryComplete(page);
	await at();
	await walkOpenStates(page, at, { wide: true, hints: false });
	const { faults, stale } = judgeLongText(
		[...seen.values()],
		LONG_TEXT_EXCEPTIONS,
	);
	expect(
		faults.map(longTextLine),
		"Shorten it, or put the detail behind Help",
	).toEqual([]);
	expect(stale, "Remove these from LONG_TEXT_EXCEPTIONS").toEqual([]);
});
