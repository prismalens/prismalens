// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

const ACCENTS: Record<string, string> = {
	a: "à",
	e: "é",
	i: "ï",
	o: "ö",
	u: "ü",
	c: "ç",
	n: "ñ",
	y: "ý",
	A: "Å",
	E: "É",
	I: "Î",
	O: "Ø",
	U: "Û",
	C: "Ç",
	N: "Ñ",
	Y: "Ý",
};

/**
 * Copy as a longer language would draw it: accented, 40% longer, and bracketed so a cut
 * end shows. Applying it twice changes nothing.
 */
export function pseudo(text: string): string {
	if (!text.trim() || text.startsWith("⟦")) return text;
	const body = Array.from(text, (c) => ACCENTS[c] ?? c).join("");
	const pad = "·".repeat(Math.ceil(text.length * 0.4));
	return `⟦${body}${pad}⟧`;
}

/** A project mark's letter or emoji is one character in every language. */
const SKIP = "script, style, [data-mark=monogram], [data-mark=emoji]";

/**
 * Draws every text node under `root` as `pseudo`, including nodes added later such as a
 * popover's; returns a function that puts the originals back.
 */
export function pseudoLocalise(root: HTMLElement): () => void {
	// Each node's original text and the text this wrote, so restore skips nodes the app changed since.
	const originals = new Map<Text, { data: string; wrote: string }>();
	const apply = (n: Node) => {
		if (n.nodeType === Node.TEXT_NODE) {
			const t = n as Text;
			if (t.parentElement?.closest(SKIP)) return;
			const next = pseudo(t.data);
			if (next === t.data) return;
			originals.set(t, { data: t.data, wrote: next });
			t.data = next;
			return;
		}
		if (n instanceof Element && n.closest(SKIP)) return;
		for (const c of Array.from(n.childNodes)) apply(c);
	};
	apply(root);
	const observer = new MutationObserver((changes) => {
		for (const m of changes) {
			if (m.type === "characterData") apply(m.target);
			for (const n of Array.from(m.addedNodes)) apply(n);
		}
	});
	observer.observe(root, {
		subtree: true,
		childList: true,
		characterData: true,
	});
	return () => {
		observer.disconnect();
		for (const [t, { data, wrote }] of originals)
			if (t.isConnected && t.data === wrote) t.data = data;
	};
}
