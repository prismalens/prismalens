// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { expect, type Locator, type Page } from "@playwright/test";

// #1477: 24 seconds at 4x CPU needs headroom for slower CI runners.
export const GALLERY_COMPLETE = { timeout: 60_000 };

export async function galleryComplete(page: Page) {
	await expect(
		page.locator('[data-testid="design-gallery"][data-complete="true"]'),
	).toBeVisible(GALLERY_COMPLETE);
	// A name measured in the fallback font is another width, and `fonts.ready` resolves before an unasked font loads.
	await page.evaluate(async () => {
		await Promise.allSettled(Array.from(document.fonts, (f) => f.load()));
	});
}

/** Returns once nothing is on its way: a box easing to its new height hides what is past its edge. */
export async function motionDone(page: Page) {
	await page.waitForFunction(() =>
		document
			.getAnimations()
			.every(
				(a) =>
					a.playState !== "running" ||
					a.effect?.getComputedTiming().endTime === Number.POSITIVE_INFINITY,
			),
	);
}

/** Finishes the scroll of each list in `stage` that follows its end: rounding leaves some a pixel short, by timing. */
export async function followToEnd(stage: Locator) {
	await stage.evaluate((el) => {
		for (const list of el.querySelectorAll("*")) {
			const short = list.scrollHeight - list.clientHeight - list.scrollTop;
			if (list.scrollTop > 0 && short > 0 && short < 2)
				list.scrollTop = list.scrollHeight;
		}
	});
}

const SECTIONS = '[data-testid="design-gallery"] > div > section';

/** Returns once no gallery section has changed height for a second: late parts have all landed. */
export async function galleryStill(page: Page) {
	await page.waitForFunction(
		(selector) => {
			const seen = globalThis as { __heights?: string; __since?: number };
			const heights = Array.from(document.querySelectorAll(selector), (s) =>
				s.getBoundingClientRect().height.toFixed(3),
			).join();
			if (heights !== seen.__heights) {
				seen.__heights = heights;
				seen.__since = performance.now();
			}
			return performance.now() - (seen.__since ?? 0) > 1_000;
		},
		SECTIONS,
		GALLERY_COMPLETE,
	);
}

/**
 * Draws only the sections from the first to the last that hold one of `ids`; none draws them all.
 * The rest keep their exact height and the page its scroll width, so every state stays where it is
 * on the whole page: a state drawn at another fraction of a pixel is another picture.
 */
export async function drawOnly(page: Page, ids?: readonly string[]) {
	await page.evaluate(
		({ selector, ids }) => {
			const sections = Array.from(
				document.querySelectorAll<HTMLElement>(selector),
			);
			const at = ids?.map((id) => {
				const i = sections.findIndex((s) =>
					s.querySelector(`[data-kit-state="${id}"]`),
				);
				if (i < 0) throw new Error(`no gallery section holds "${id}"`);
				return i;
			});
			const frame = sections[0]?.closest<HTMLElement>(
				'[data-testid="design-gallery"]',
			);
			if (frame && !frame.querySelector("[data-scroll-width]")) {
				const wide = frame.scrollWidth;
				const keep = document.createElement("div");
				keep.dataset.scrollWidth = String(wide);
				keep.style.cssText = "flex:none;height:1px;margin-top:-41px";
				sections.at(-1)?.append(keep);
				keep.style.width = `${wide - (keep.getBoundingClientRect().left - frame.getBoundingClientRect().left + frame.scrollLeft)}px`;
				sections.at(-1)?.after(keep);
			}
			const [first, last] = at
				? [Math.min(...at), Math.max(...at)]
				: [0, sections.length];
			const seen = globalThis as { __drawn?: string };
			if (seen.__drawn === `${first}-${last}`) return;
			seen.__drawn = `${first}-${last}`;
			const heights = sections.map((s) => s.getBoundingClientRect().height);
			sections.forEach((s, i) => {
				const drawn = i >= first && i <= last;
				s.style.height = drawn ? "" : `${heights[i]}px`;
				s.style.contentVisibility = drawn ? "" : "hidden";
			});
		},
		{ selector: SECTIONS, ids },
	);
}

/**
 * The gallery draws menus forced open. They load after first paint and each takes
 * focus as it mounts, which would close a popup a test had already opened. This
 * returns once focus has rested on one of them.
 */
/** `lane` draws that gallery file alone (`/_design?lane=kit`), for a spec that drives only its states. */
export async function openGallery(page: Page, lane?: string) {
	// No `visit`: its first-paint cutoff is shorter than the gallery needs (#1394).
	await page.goto(lane ? `/_design?lane=${lane}` : "/_design");
	await galleryComplete(page);
	// A late surface menu takes focus when its placeholder is replaced, closing an open picker.
	await expect(
		page.locator(
			'[data-testid="design-gallery"] [data-testid*="."][data-testid$="-more"]:not([aria-haspopup])',
		),
	).toHaveCount(0, GALLERY_COMPLETE);
	await page.waitForFunction(() => {
		const seen = globalThis as { __restsOn?: Element; __restsAt?: number };
		const el = document.activeElement;
		if (el?.getAttribute("role") !== "menu") return false;
		if (seen.__restsOn !== el) {
			seen.__restsOn = el;
			seen.__restsAt = performance.now();
		}
		return performance.now() - (seen.__restsAt ?? 0) > 500;
	});
}
