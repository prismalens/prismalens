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
 * Constant shape on any page (GUIDELINES rules 22 to 24, THREADS rule 25): rows of one list with
 * unlike heights, a state drawn in unlike colours, and the details box's blocks in order.
 * Marks up to two rows of each list for `hoverShifts`. Runs in the page, like `measurePage`.
 */
export function measureShape() {
	const seen = (el: Element) => {
		const r = el.getBoundingClientRect();
		return r.width > 0 && r.height > 0;
	};
	const words = (el: Element | null) =>
		(el?.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 40);
	const lists: { name: string; rows: Element[] }[] = [];
	const threads: Element[] = [];
	const rowHeights: string[] = [];
	for (const row of Array.from(document.querySelectorAll("[data-list-row]"))) {
		if (!seen(row)) continue;
		// The wrap holds what a state adds under the row's link, such as a fix. A row without
		// one is a fault: its own height can stay the same while the row grows.
		const wrap = row.closest("[data-testid=thread-row-wrap]");
		if (wrap) threads.push(wrap);
		else rowHeights.push(`threads: no thread-row-wrap: ${words(row)}`);
	}
	lists.push({ name: "threads", rows: threads });
	const control = "a, button, input, [role=option], [role=menuitem]";
	for (const list of Array.from(
		document.querySelectorAll(
			"ul, ol, tbody, [role=list], [role=listbox], [role=menu]",
		),
	)) {
		// A conversation and written prose are read, not scanned: their items differ by nature.
		if (
			list.closest(
				"[data-at], [data-testid=transcript], .list-disc, .list-decimal",
			)
		)
			continue;
		if (list.querySelector("[data-at], [data-list-row]")) continue;
		const rows = Array.from(list.children).filter(
			(el) =>
				seen(el) &&
				(el.matches(control) || el.querySelector(control)) &&
				// An opened row shows its content below it.
				!el.querySelector("ul, ol, table, [aria-expanded=true]"),
		);
		const tops = new Set(
			rows.map((r) => Math.round(r.getBoundingClientRect().top)),
		);
		// Cards side by side are a grid, not rows.
		if (rows.length < 2 || tops.size < rows.length) continue;
		const labelled = list.closest("[aria-label], [data-testid]");
		lists.push({
			name:
				labelled?.getAttribute("aria-label") ??
				labelled?.getAttribute("data-testid") ??
				words(rows[0] ?? null),
			rows,
		});
	}
	for (const { name, rows } of lists) {
		const heights = new Map<number, Element>();
		for (const row of rows) {
			const h = Math.round(row.getBoundingClientRect().height);
			if (![...heights.keys()].some((k) => Math.abs(k - h) <= 1))
				heights.set(h, row);
		}
		const [first, ...others] = [...heights];
		for (const [h, row] of others)
			rowHeights.push(
				`${name}: ${h} px beside ${first?.[0]} px: ${words(row)}`,
			);
		for (const row of rows.slice(0, 2))
			row.setAttribute("data-shape-row", name);
	}
	const looks = new Map<string, Set<string>>();
	// The router marks the open page's link data-status=active; that is no state of a thread.
	for (const el of Array.from(
		document.querySelectorAll<HTMLElement>("[data-status]:not(a)"),
	)) {
		const mark = el.querySelector("svg") ?? el.firstElementChild ?? el;
		if (!seen(mark)) continue;
		const state = el.dataset.status ?? "";
		const set = looks.get(state) ?? new Set<string>();
		looks.set(state, set.add(getComputedStyle(mark).color));
	}
	// The gallery shows a box per state; the fullest one stands for the page.
	const boxBlocks = Array.from(
		document.querySelectorAll("[data-testid=details-card]"),
		(card) =>
			Array.from(
				card.querySelectorAll<HTMLElement>("[data-block]"),
				(b) => b.dataset.block ?? "",
			),
	).reduce((a, b) => (b.length > a.length ? b : a), []);
	return {
		rowHeights,
		looks: Object.fromEntries([...looks].map(([s, set]) => [s, [...set]])),
		boxBlocks,
	};
}

/**
 * A row's title and what lies on top at the end of its visible text; null when it has none.
 * The title is a thread row's link, or else the row's first element that holds text of its own.
 */
function readTitle(row: Element) {
	const own = (el: Element) =>
		Array.from(el.childNodes).some(
			(n) => n.nodeType === Node.TEXT_NODE && n.textContent?.trim(),
		);
	const title =
		row.querySelector("[data-testid=thread-row]") ??
		(row.matches(":has([data-list-row])")
			? null
			: [row, ...Array.from(row.querySelectorAll("*"))].find(
					(el) => own(el) && el.getBoundingClientRect().width > 1,
				));
	if (!title) return null;
	const text = document.createRange();
	text.selectNodeContents(title);
	const box = title.getBoundingClientRect();
	const right = Math.min(box.right, text.getBoundingClientRect().right);
	const top = document.elementFromPoint(right - 3, box.top + box.height / 2);
	return {
		name: (title.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 40),
		x: box.left,
		y: box.top,
		width: box.width,
		clear: !!top && (top.contains(title) || title.contains(top)),
	};
}

/** Points at up to `max` of the rows `measureShape` marked; each whose title moved, narrowed or was covered. */
export async function hoverShifts(page: Page, max = 8): Promise<string[]> {
	const rows = page.locator("[data-shape-row]:visible");
	const out: string[] = [];
	// At rest the pointer is off every row: the far corner, never 0,0, where a list may start.
	const size = page.viewportSize() ?? { width: 1280, height: 800 };
	const leave = () => page.mouse.move(size.width - 1, size.height - 1);
	for (const row of (await rows.all()).slice(0, max)) {
		await row.scrollIntoViewIfNeeded();
		await leave();
		await page.waitForTimeout(50);
		const rest = await row.evaluate(readTitle);
		const box = await row.boundingBox();
		if (!rest || !box) {
			out.push(`${(await row.innerText()).slice(0, 40)}: no title to read`);
			continue;
		}
		await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
		// Long enough for a hover transition to end.
		await page.waitForTimeout(200);
		const over = await row.evaluate(readTitle);
		if (!over) continue;
		const [dx, dy, dw] = [
			over.x - rest.x,
			over.y - rest.y,
			over.width - rest.width,
		].map(Math.round);
		if (dx || dy || dw)
			out.push(`${rest.name}: moved ${dx},${dy} px, width ${dw} px`);
		else if (rest.clear && !over.clear) out.push(`${rest.name}: covered`);
	}
	await leave();
	return out;
}
