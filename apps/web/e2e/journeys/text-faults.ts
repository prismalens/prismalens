// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** A run of text the page cuts off and gives no way to read whole (UIQ1). */
export interface TextFault {
	kind: "cut-x" | "cut-y";
	/** Where it is, stable across copy changes: the testid path, then the cutting box's tag. */
	where: string;
	/** The text, for the message only; the ratchet never keys on it. */
	text: string;
}

/**
 * Every visible text run that a box with hidden overflow cuts, read in the page through
 * `page.evaluate`, so it closes over nothing. A cut is fine when it is a kit `Text` truncate
 * (`data-full-text`) or a line clamp inside the kit's Clamp; a box that scrolls on that axis
 * is not a cut, since the rest is a scroll away. Sideways page scroll is `sidewaysFaults`.
 */
export function textFaults(): TextFault[] {
	const out: TextFault[] = [];
	const where = (el: Element, box: Element) => {
		const ids: string[] = [];
		for (let e: Element | null = el; e; e = e.parentElement) {
			const id =
				e.getAttribute("data-testid") ??
				e.getAttribute("data-kit-state") ??
				e.getAttribute("data-gallery-state");
			if (id) ids.unshift(id);
		}
		return `${ids.join(">") || "page"}|${box.tagName.toLowerCase()}`;
	};
	const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
	const seen = new Set<string>();
	for (let n = walker.nextNode(); n; n = walker.nextNode()) {
		const text = n.textContent?.trim() ?? "";
		const el = n.parentElement;
		if (!text || !el || el.closest("script, style, noscript, svg")) continue;
		if (
			!el.checkVisibility({ visibilityProperty: true, opacityProperty: true })
		)
			continue;
		if (el.closest(".tsqd-parent-container")) continue;
		const range = document.createRange();
		range.selectNodeContents(n);
		const rects = Array.from(range.getClientRects()).filter(
			(r) => r.width > 0 && r.height > 0,
		);
		if (rects.length === 0) continue;
		const left = Math.min(...rects.map((r) => r.left));
		const right = Math.max(...rects.map((r) => r.right));
		const top = Math.min(...rects.map((r) => r.top));
		const bottom = Math.max(...rects.map((r) => r.bottom));
		let x = true;
		let y = true;
		for (
			let box: Element | null = el;
			box && (x || y);
			box = box.parentElement
		) {
			const css = getComputedStyle(box);
			const r = box.getBoundingClientRect();
			// Screen-reader-only text sits in a 1px clipped box on purpose.
			if (r.width <= 1 || r.height <= 1) break;
			const inner = {
				left: r.left + box.clientLeft,
				right: r.left + box.clientLeft + box.clientWidth,
				top: r.top + box.clientTop,
				bottom: r.top + box.clientTop + box.clientHeight,
			};
			const cuts = (o: string) => o === "hidden" || o === "clip";
			const scrolls = (o: string) => o === "auto" || o === "scroll";
			const fine =
				!!box.closest("[data-full-text]") ||
				(css.webkitLineClamp !== "none" && !!box.closest("[data-clamp]"));
			if (x && cuts(css.overflowX)) {
				if ((left < inner.left - 1 || right > inner.right + 1) && !fine) {
					const k = `x${where(el, box)}${text}`;
					if (!seen.has(k))
						out.push({ kind: "cut-x", where: where(el, box), text });
					seen.add(k);
				}
				x = false;
			} else if (scrolls(css.overflowX)) x = false;
			if (y && cuts(css.overflowY)) {
				if ((top < inner.top - 1 || bottom > inner.bottom + 1) && !fine) {
					const k = `y${where(el, box)}${text}`;
					if (!seen.has(k))
						out.push({ kind: "cut-y", where: where(el, box), text });
					seen.add(k);
				}
				y = false;
			} else if (scrolls(css.overflowY)) y = false;
		}
	}
	return out;
}

/** Faults counted by where they are, kind and checkpoint: the ratchet's shape. */
export function countFaults(
	checkpoint: string,
	faults: readonly TextFault[],
): Record<string, number> {
	const counts: Record<string, number> = {};
	for (const f of faults) {
		const key = `${checkpoint}|${f.kind}|${f.where}`;
		counts[key] = (counts[key] ?? 0) + 1;
	}
	return counts;
}

/**
 * The ratchet: a key over its allowance is a new fault; a key under it must be lowered in
 * the file, so the list only shrinks. Empty when the counts match exactly.
 */
export function ratchetBreaks(
	seen: Readonly<Record<string, number>>,
	allowed: Readonly<Record<string, number>>,
): { over: string[]; under: string[] } {
	const keys = new Set([...Object.keys(seen), ...Object.keys(allowed)]);
	const over: string[] = [];
	const under: string[] = [];
	for (const k of [...keys].sort()) {
		const s = seen[k] ?? 0;
		const a = allowed[k] ?? 0;
		if (s > a) over.push(`${k}: ${s} (allowed ${a})`);
		else if (s < a) under.push(`${k}: ${s} (allowed ${a})`);
	}
	return { over, under };
}
