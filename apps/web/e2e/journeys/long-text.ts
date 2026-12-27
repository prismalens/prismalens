// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** A visible block of authored prose that says too much. */
export interface LongText {
	/** The testid path, then the block's tag. */
	where: string;
	text: string;
	sentences: number;
	length: number;
	why: "over 90 characters" | "two or more sentences over 72 characters";
}

/** Text past the limit for good cause: a warning of lost work, or a path the person must act on. */
export interface LongTextException {
	text: string;
	reason: string;
}

export const LONG_TEXT_EXCEPTIONS: readonly LongTextException[] = [
	{
		text: "If an editor or process saves a file after its final safety check but before rewind, Undo, or Restore overwrites or deletes it, that save may be lost and may not be in the backup.",
		reason: "lost work, in the words agreed in #1193",
	},
	{
		text: "Undo and Restore may normalize mixed or noncanonical line endings to the checkout format; they do not promise byte-for-byte recovery.",
		reason: "changed files, in the words agreed in #1193",
	},
	{
		text: "Claude Code's ACP adapter at /usr/local/bin/claude-code-acp (0.9.1) uses protocol 2; this PrismaLens supports 1. Update or remove that adapter.",
		reason: "the path to update",
	},
	{
		text: 'Your own OpenCode settings let tools run without asking. Change "*" in /home/dev/.config/opencode/opencode.json, or run this thread at Full access.',
		reason: "the file to change",
	},
];

/**
 * Faults no exception covers, and the entries that match no fault: an entry matches a block's
 * whole text.
 */
export function judgeLongText(
	faults: readonly LongText[],
	exceptions: readonly LongTextException[],
): { faults: LongText[]; stale: string[] } {
	const listed = new Set(exceptions.map((e) => e.text));
	const seen = new Set(faults.map((f) => f.text));
	return {
		faults: faults.filter((f) => !listed.has(f.text)),
		stale: exceptions.map((e) => e.text).filter((t) => !seen.has(t)),
	};
}

export function longTextLine(f: LongText): string {
	return `${f.where}: ${f.why} (${f.sentences} sentences, ${f.length}): "${f.text}"`;
}

/**
 * Every visible prose block over 90 characters, or over 72 with more than one sentence. A block
 * is a block-level text container with its inline children; runs in the page, closing over nothing.
 */
export function longText(): LongText[] {
	// What is not an explanation, by the marker it carries in the DOM.
	const skip = [
		// Conversation, agent output and what a user typed.
		"[data-from]",
		'[data-testid="transcript-prose"]',
		'[data-testid="transcript-operator"]',
		'[data-testid="turn-input"]',
		'[data-testid="turn-input-body"]',
		'[data-testid="message-edit"]',
		'[data-testid="transcript-thinking"]',
		'[data-testid="transcript-thought"]',
		'[data-testid="transcript-outcome"]',
		'[data-testid="transcript-ask"]',
		'[data-testid="transcript-attachments"]',
		'[data-testid="inbound-words"]',
		'[data-testid="tree-message"]',
		'[data-testid="aside"]',
		'[data-testid="rail-card"]',
		'[data-testid="plan"]',
		'[data-testid="gallery-fix-draft"]',
		'[data-kit-state="block-table"]',
		'[data-kit-state="block-diff-row"]',
		'[data-fact="title"]',
		// One notice that lists many threads.
		'[data-testid="threads-stopped"]',
		// Code, tool activity, diffs, and file, commit and review content.
		"pre",
		".xterm",
		'[data-testid="tool-line"]',
		'[data-testid="tool-group"]',
		'[data-testid="transcript-tools"]',
		'[data-testid="live-step"]',
		'[data-testid="step-output"]',
		'[data-testid="diff-patch"]',
		'[data-testid="diff-comment-added"]',
		'[data-testid="file-view-editor"]',
		'[data-testid="evidence-file-code"]',
		'[data-testid="pr-check-tail"]',
		'[data-testid="pr-review-threads"]',
		'[data-testid="pr-view-title"]',
		// Release notes.
		'[data-testid="about-release-notes"]',
		'[data-testid="update-highlights"]',
		// Inputs.
		"input",
		"textarea",
		"select",
		"[contenteditable=true]",
		// Opened on purpose or passing: Help, tooltips, popovers, dialogs, menus, toasts.
		"[data-float]",
		"[role=tooltip]",
		"[role=dialog]",
		"[role=alertdialog]",
		"[role=menu]",
		"[role=listbox]",
		// A control's label is not an explanation.
		"button",
		"[role=button]",
		"[role=option]",
		// Names, titles and paths the kit cuts, and long messages folded behind Show more.
		"[data-full-text]",
		"[data-clamp]",
		// Screen readers only, and a closed disclosure.
		".sr-only",
		"details:not([open]) > :not(summary)",
		// Not the product.
		"script, style, noscript, svg, .tsqd-parent-container",
		"[data-gallery-state] > h2",
	].join(",");
	const inlineTags = /^(A|ABBR|B|CODE|EM|I|KBD|MARK|SMALL|SPAN|STRONG|TIME)$/;
	const isInline = (el: Element) => {
		const display = getComputedStyle(el).display;
		if (display.startsWith("inline") || display === "contents") return true;
		// A flex row blockifies its children; a link or code beside loose words is still prose.
		return (
			inlineTags.test(el.tagName) &&
			Array.from(el.parentElement?.childNodes ?? []).some(
				(n) => n.nodeType === Node.TEXT_NODE && !!n.textContent?.trim(),
			)
		);
	};
	const shown = (el: Element, node: Node) => {
		if (
			!el.checkVisibility({ visibilityProperty: true, opacityProperty: true })
		)
			return false;
		for (let e: Element | null = el; e; e = e.parentElement) {
			const css = getComputedStyle(e);
			if (css.overflowX === "visible" && css.overflowY === "visible") continue;
			const r = e.getBoundingClientRect();
			if (r.width <= 1 || r.height <= 1) return false;
		}
		const range = document.createRange();
		range.selectNodeContents(node);
		return Array.from(range.getClientRects()).some(
			(r) => r.width > 0 && r.height > 0,
		);
	};
	const blocks = new Map<Element, string>();
	const walker = document.createTreeWalker(
		document.body,
		NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT,
	);
	for (let n = walker.nextNode(); n; n = walker.nextNode()) {
		const br = n.nodeName === "BR";
		if (n.nodeType !== Node.TEXT_NODE && !br) continue;
		const el = n.parentElement;
		if (!el || el.closest(skip)) continue;
		if (!br && n.textContent?.trim() && !shown(el, n)) continue;
		let block = el;
		while (block !== document.body && block.parentElement && isInline(block))
			block = block.parentElement;
		blocks.set(
			block,
			(blocks.get(block) ?? "") + (br ? " " : (n.textContent ?? "")),
		);
	}
	const out: LongText[] = [];
	for (const [block, raw] of blocks) {
		const text = raw.replace(/\s+/g, " ").trim();
		// A block that is itself code is a command or a path, not a sentence about one.
		if (!text || /^(CODE|KBD|SAMP)$/.test(block.tagName)) continue;
		// Ellipses and abbreviations end nothing; a dot inside a name or version has no space after it.
		const sentences = text
			.replace(/…|\.{2,}/g, " ")
			.replace(/\b(e\.g|i\.e|vs|etc)\./gi, "$1")
			.split(/[.!?]+["'”’)\]]*(?=\s|$)/)
			.filter((s) => /[\p{L}\p{N}]/u.test(s)).length;
		const length = [...text].length;
		if (length <= 72 || (length <= 90 && sentences < 2)) continue;
		const ids: string[] = [];
		for (let e: Element | null = block; e; e = e.parentElement) {
			const id =
				e.getAttribute("data-testid") ??
				e.getAttribute("data-kit-state") ??
				e.getAttribute("data-gallery-state");
			if (id) ids.unshift(id);
		}
		out.push({
			where: `${ids.join(">") || "page"}|${block.tagName.toLowerCase()}`,
			text,
			sentences,
			length,
			why:
				length > 90
					? "over 90 characters"
					: "two or more sentences over 72 characters",
		});
	}
	return out;
}
