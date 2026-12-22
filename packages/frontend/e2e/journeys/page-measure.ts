// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { Page } from "@playwright/test";

/**
 * The design matrix's per-page measure (#1020): small targets, phone tap overlaps, clipped
 * text and the main area's control count. Runs in the page through `page.evaluate`, so it
 * closes over nothing.
 */
export function measurePage() {
	const sel =
		"button, a[href], input:not([type=hidden]), textarea, [role=button], [role=tab], [role=combobox], [role=switch], [role=menuitem]";
	const shown = (el: HTMLElement) => {
		const r = el.getBoundingClientRect();
		return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight;
	};
	const main = document.querySelector<HTMLElement>("main");
	const controls = main
		? Array.from(main.querySelectorAll<HTMLElement>(sel)).filter(shown).length
		: 0;
	const small: { name: string; w: number; h: number }[] = [];
	const overlaps: string[] = [];
	// What a finger hits: the box, widened by a centred ::after tap area (tokens.css, #848).
	const hitOf = (el: HTMLElement) => {
		const r = el.getBoundingClientRect();
		const a = getComputedStyle(el, "::after");
		const on = a.content !== "none" && a.position === "absolute";
		const w = Math.max(r.width, on ? Number.parseFloat(a.width) || 0 : 0);
		const h = Math.max(r.height, on ? Number.parseFloat(a.height) || 0 : 0);
		const x = r.left + r.width / 2;
		const y = r.top + r.height / 2;
		return {
			left: x - w / 2,
			right: x + w / 2,
			top: y - h / 2,
			bottom: y + h / 2,
			w,
			h,
		};
	};
	const phoneHits: { el: HTMLElement; box: ReturnType<typeof hitOf> }[] = [];
	const nameOf = (el: HTMLElement) =>
		(el.getAttribute("aria-label") ?? el.textContent ?? el.tagName)
			.trim()
			.slice(0, 40);
	for (const el of Array.from(document.querySelectorAll<HTMLElement>(sel))) {
		const r = el.getBoundingClientRect();
		if (r.width === 0 || r.height === 0 || r.bottom < 0 || r.top > innerHeight)
			continue;
		if (el.closest(".tsqd-parent-container")) continue;
		const box = hitOf(el);
		if (box.w < 24 || box.h < 24)
			small.push({
				name: nameOf(el),
				w: Math.round(box.w),
				h: Math.round(box.h),
			});
		if (innerWidth < 768) {
			// A finger meets only the part its scroll panes show: a row past the pane's edge is cut there (#1238).
			const cut = { ...box };
			for (
				let p = el.parentElement;
				p && p !== document.body;
				p = p.parentElement
			) {
				const s = getComputedStyle(p);
				if (s.overflowX === "visible" && s.overflowY === "visible") continue;
				const r = p.getBoundingClientRect();
				cut.left = Math.max(cut.left, r.left);
				cut.right = Math.min(cut.right, r.right);
				cut.top = Math.max(cut.top, r.top);
				cut.bottom = Math.min(cut.bottom, r.bottom);
			}
			if (cut.right > cut.left && cut.bottom > cut.top)
				phoneHits.push({ el, box: cut });
		}
	}
	// The sticky or fixed layer a control rides in, if any: the header and the composer.
	const layerOf = (el: HTMLElement) => {
		for (let n: HTMLElement | null = el; n; n = n.parentElement) {
			const p = getComputedStyle(n).position;
			if (p === "sticky" || p === "fixed") return n;
		}
		return null;
	};
	// A layer drawn over the overlap covers the other control there: a finger meets the layer (#1238).
	const covered = (a: HTMLElement, b: HTMLElement, cx: number, cy: number) => {
		const la = layerOf(a);
		const lb = layerOf(b);
		if (la === lb) return false;
		return [la, lb].some((l) => {
			if (!l) return false;
			const r = l.getBoundingClientRect();
			return cx >= r.left && cx <= r.right && cy >= r.top && cy <= r.bottom;
		});
	};
	// Two tap areas that overlap give one control the other's taps: neighbours sit 12 px apart.
	phoneHits.forEach((a, i) => {
		for (const b of phoneHits.slice(i + 1)) {
			if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
			const left = Math.max(a.box.left, b.box.left);
			const top = Math.max(a.box.top, b.box.top);
			const x = Math.min(a.box.right, b.box.right) - left;
			const y = Math.min(a.box.bottom, b.box.bottom) - top;
			if (x > 0.5 && y > 0.5 && !covered(a.el, b.el, left + x / 2, top + y / 2))
				overlaps.push(
					`${nameOf(a.el)} / ${nameOf(b.el)} ${Math.round(x)}x${Math.round(y)}`,
				);
		}
	});
	const clip: string[] = [];
	for (const el of Array.from(
		document.querySelectorAll<HTMLElement>("body *"),
	)) {
		if (el.children.length > 0 || !el.textContent?.trim()) continue;
		const s = getComputedStyle(el);
		const hides = s.overflowX !== "visible" || s.overflowY !== "visible";
		if (!hides) continue;
		const cut =
			el.scrollWidth > el.clientWidth + 1 && s.textOverflow !== "ellipsis";
		const cutV =
			el.scrollHeight > el.clientHeight + 2 &&
			s.overflowY === "hidden" &&
			!s.webkitLineClamp?.match(/\d/);
		// Screen-reader-only text is clipped to 1 px on purpose.
		if ((cut || cutV) && el.getBoundingClientRect().width > 1)
			clip.push(el.textContent.trim().slice(0, 60));
	}
	return {
		smallTargets: small,
		tapOverlaps: overlaps.slice(0, 20),
		clipped: clip.slice(0, 20),
		controls,
	};
}

/**
 * The thread surfaces' constant shape: rows of more than one height, a state drawn in more
 * than one colour, and the details box's blocks in order. Runs in the page, like `measurePage`.
 */
export function measureShape() {
	const seen = (el: Element) => {
		const r = el.getBoundingClientRect();
		return r.width > 0 && r.height > 0;
	};
	const heights = new Map<number, string>();
	let unwrapped = 0;
	for (const row of Array.from(document.querySelectorAll("[data-list-row]"))) {
		// The wrap holds what a state adds under the row's link, such as a fix. A row without
		// one is named, since its own height can stay the same while the row grows.
		const wrap = row.closest("[data-testid=thread-row-wrap]");
		const box = wrap ?? row;
		if (!wrap && seen(row)) unwrapped++;
		if (!seen(box)) continue;
		const h = Math.round(box.getBoundingClientRect().height);
		if (!heights.has(h))
			heights.set(h, (row.textContent ?? "").trim().slice(0, 40));
	}
	const looks = new Map<string, Set<string>>();
	const look = (state: string, el: Element) => {
		const mark = el.querySelector("svg") ?? el.firstElementChild ?? el;
		if (!seen(mark)) return;
		const set = looks.get(state) ?? new Set<string>();
		looks.set(state, set.add(getComputedStyle(mark).color));
	};
	// The router marks the open page's link data-status=active; that is no state of a thread.
	for (const el of Array.from(
		document.querySelectorAll<HTMLElement>("[data-status]:not(a)"),
	))
		look(el.dataset.status ?? "", el);
	return {
		rowHeights: [...heights].map(([h, row]) => `${h} px: ${row}`),
		unwrappedRows: unwrapped,
		stateLooks: [...looks]
			.filter(([, colours]) => colours.size > 1)
			.map(([state, colours]) => `${state}: ${[...colours].join(" / ")}`),
		boxBlocks: Array.from(
			document.querySelectorAll<HTMLElement>(
				"[data-testid=details-card] [data-block]",
			),
			(b) => b.dataset.block ?? "",
		),
	};
}

/** What lies on top at the end of a title's visible text, kept on `window` between two reads. */
function titleEnd(title: Element) {
	const text = document.createRange();
	text.selectNodeContents(title);
	const box = title.getBoundingClientRect();
	const right = Math.min(box.right, text.getBoundingClientRect().right);
	const top = document.elementFromPoint(right - 3, box.top + box.height / 2);
	const w = window as unknown as { titleEnd?: Element | null };
	const before = w.titleEnd;
	w.titleEnd = top;
	return (
		!!top && top !== before && !top.contains(title) && !title.contains(top)
	);
}

/** Points at up to `max` thread rows in turn; each whose title moved, changed width or was covered. */
export async function hoverShifts(page: Page, max = 4): Promise<string[]> {
	const rows = page.locator("[data-list-row]:visible");
	const out: string[] = [];
	// At rest the pointer is off every row: the far corner, never 0,0, where a list may start.
	const size = page.viewportSize() ?? { width: 1280, height: 800 };
	const leave = () => page.mouse.move(size.width - 1, size.height - 1);
	for (let i = 0; i < Math.min(max, await rows.count()); i++) {
		const row = rows.nth(i);
		const title = row.getByTestId("row-title").first();
		if ((await title.count()) === 0) {
			out.push(`${(await row.innerText()).slice(0, 40)}: no row-title to read`);
			continue;
		}
		await leave();
		const rest = await title.boundingBox();
		await title.evaluate(titleEnd);
		await row.hover();
		// Long enough for a hover transition to end.
		await page.waitForTimeout(200);
		const over = await title.boundingBox();
		const covered = await title.evaluate(titleEnd);
		if (!rest || !over) continue;
		const dx = Math.round(over.x - rest.x);
		const dw = Math.round(over.width - rest.width);
		const name = (await title.innerText()).slice(0, 40);
		if (dx || dw) out.push(`${name}: moved ${dx} px, width ${dw} px`);
		else if (covered) out.push(`${name}: covered`);
	}
	await leave();
	return out;
}
