// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { confirmed, failed, resolved } from "@/lib/feedback";

/** A copy's action key: copying the same text again clears its failure, other text leaves it. */
export const copyKey = (text: string) => `copy:${text}`;
/** Text that never loaded is known only by where it was to come from. */
const loadKey = (source: string) => `copy-load:${source}`;

interface CopyOf {
	/** The name it is saved under when the clipboard is blocked. */
	file?: string;
	/** What is copied, such as one thread's transcript, for text that may not load. */
	source?: string;
}

/** Copies still failing: one that the same copy's success overtook says nothing. */
const failing = new Set<{ key: string; overtaken: boolean }>();

function copied(text: string, source?: string) {
	for (const key of [copyKey(text), ...(source ? [loadKey(source)] : [])]) {
		resolved(key);
		for (const f of failing) if (f.key === key) f.overtaken = true;
	}
}

/** Copies to the clipboard; a blocked clipboard tries the older copy, then offers a file. */
export async function copyText(text: string, file?: string): Promise<boolean> {
	return copyWith(
		() => navigator.clipboard.writeText(text),
		Promise.resolve(text),
		{ file },
	);
}

/** Copies a file's path and says so, since the button that did it shows nothing. */
export async function copyPath(path: string): Promise<void> {
	if (await copyText(path)) confirmed({ what: "Path copied" });
}

/**
 * Copies text (and HTML) still being made, such as from a module loaded on click:
 * a ClipboardItem of promises keeps the click's permission while they resolve.
 */
export async function copyPending(
	text: Promise<string>,
	html?: Promise<string>,
	of: CopyOf = {},
): Promise<boolean> {
	if (typeof ClipboardItem === "undefined")
		return copyWith(
			async () => navigator.clipboard.writeText(await text),
			text,
			of,
		);
	const blob = (type: string) => (s: string) => new Blob([s], { type });
	return copyWith(
		() =>
			navigator.clipboard.write([
				new ClipboardItem({
					"text/plain": text.then(blob("text/plain")),
					...(html ? { "text/html": html.then(blob("text/html")) } : {}),
				}),
			]),
		text,
		of,
	);
}

/** The pre-async copy: a hidden selection and `copy`; true when the browser took it. */
function legacyCopy(text: string): boolean {
	const area = document.createElement("textarea");
	area.value = text;
	area.setAttribute("readonly", "");
	area.style.cssText = "position:fixed;top:0;left:0;opacity:0";
	const back = document.activeElement as HTMLElement | null;
	document.body.append(area);
	area.select();
	let ok = false;
	try {
		ok = document.execCommand("copy");
	} catch {
		ok = false;
	}
	area.remove();
	back?.focus?.();
	return ok;
}

function saveFile(text: string, name: string) {
	const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
	const a = document.createElement("a");
	a.href = url;
	a.download = name;
	a.click();
	setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** A browser error never reaches the notice; it says what happened and offers the text as a file (#1101 23.4). */
async function copyWith(
	write: () => Promise<void>,
	text: Promise<string>,
	{ file = "prismalens-copy.txt", source }: CopyOf,
): Promise<boolean> {
	try {
		if (!navigator.clipboard) throw new Error("no clipboard");
		await write();
		void text.then(
			(t) => copied(t, source),
			() => {},
		);
		return true;
	} catch {
		const got = await text.then(
			(t) => t,
			() => null,
		);
		if (got !== null && legacyCopy(got)) {
			copied(got, source);
			return true;
		}
		const key = got === null ? loadKey(source ?? file) : copyKey(got);
		const mine = { key, overtaken: false };
		failing.add(mine);
		// The notice's code loads with the first failed copy, not with every page that copies;
		// when it cannot load either, a plain notice says so and the text is saved as a file.
		await import("./clipboard-toast").then(
			({ notCopied }) => {
				if (mine.overtaken) return;
				notCopied(got, got === null ? null : () => saveFile(got, file), key);
			},
			() => {
				if (mine.overtaken) return;
				if (got !== null) saveFile(got, file);
				failed({
					key,
					what: "Not copied",
					...(got === null
						? {
								why: "PrismaLens couldn't load the text to copy.",
								next: "Try again.",
							}
						: {
								why: "The browser kept the clipboard closed.",
								next: "PrismaLens saved the text as a file instead.",
							}),
				});
			},
		);
		failing.delete(mine);
		return false;
	}
}
