// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import createDOMPurify, { type DOMPurify } from "dompurify";
import sanitizeFilename from "sanitize-filename";

/** The frame's own policy: nothing is fetched, only inline style and data images (#871). */
export const NO_FETCH = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:">`;

/** An agent's page with everything that could navigate, fetch or run taken out. */
export interface StaticPage {
	html: string;
	/** What was taken out, in the reader's words; empty when the page is whole. */
	leftOut: string[];
}

/** In the order the notice names them. */
const PARTS = [
	"links",
	"forms",
	"scripts",
	"embedded pages",
	"media",
	"remote files",
	"other content",
] as const;
type Part = (typeof PARTS)[number];

const URL_ATTRS = new Set([
	"href",
	"xlink:href",
	"src",
	"srcset",
	"poster",
	"background",
	"action",
]);
const LINK_TAGS = new Set(["a", "area"]);
/** A part of the same page, or bytes it carries; a link gets neither, since both leave the frame.
 *  Firefox follows `href` on any MathML element, so each one counts as a link. */
const INLINE_URL = /^\s*(?:#|data:image\/)/i;
/** Only words the notice: the policy, not this pattern, stops the fetch. */
const REMOTE_CSS = /@import|url\(\s*["']?\s*(?!["'#\s]|data:)/i;

/** What a `color-scheme` meta tag may say; nothing else reaches the rule made from it. */
const SCHEME_WORDS =
	/^\s*(?:light|dark|only|normal)(?:\s+(?:light|dark|only|normal))*\s*$/i;
/** `color-scheme: … dark` as a rule, or inside `prefers-color-scheme: dark`. */
const DARK_SIDE = /color-scheme\s*:[^;{}<>]{0,80}\bdark\b/i;

const TAG_PART: Record<string, Part> = {
	form: "forms",
	script: "scripts",
	iframe: "embedded pages",
	frame: "embedded pages",
	frameset: "embedded pages",
	object: "embedded pages",
	embed: "embedded pages",
	video: "media",
	audio: "media",
};
/** Dropped without a word: a reader never saw them. */
const UNSEEN = new Set(["#comment", "base", "meta", "title"]);

function removedPart(node: Node): Part | null {
	const tag = node.nodeName.toLowerCase();
	if (tag === "link")
		return (node as Element).getAttribute("rel")?.match(/\bstylesheet\b/i)
			? "remote files"
			: null;
	return UNSEEN.has(tag) ? null : (TAG_PART[tag] ?? "other content");
}

/** Splits on commas between candidates only: a URL runs to whitespace, so its own commas stay. */
function srcsetCandidates(value: string): string[] {
	const out: string[] = [];
	const re = /[\s,]*(\S+)([^,]*)/g;
	for (let m = re.exec(value); m?.[1]; m = re.exec(value)) {
		const url = m[1].replace(/,+$/, "");
		out.push((url + (url === m[1] ? m[2] : "")).trim());
		if (url !== m[1]) re.lastIndex = m.index + m[0].length - m[2].length;
	}
	return out;
}

let purify: DOMPurify | undefined;
let found = new Set<Part>();
let metaScheme: string | undefined;

/** Its own instance: hooks are per instance, and these must not reach another caller's. */
function sanitizer(): DOMPurify {
	if (purify) return purify;
	const p = createDOMPurify(window);
	if (!p.isSupported) throw new Error("This browser cannot clean a page.");
	p.addHook("uponSanitizeElement", (node, { tagName }) => {
		if (tagName === "style" && REMOTE_CSS.test(node.textContent ?? ""))
			found.add("remote files");
		if (tagName !== "meta" || metaScheme) return;
		const meta = node as Element;
		const says = meta.getAttribute("content") ?? "";
		if (
			meta.getAttribute("name")?.toLowerCase() === "color-scheme" &&
			SCHEME_WORDS.test(says)
		)
			metaScheme = says.trim();
	});
	p.addHook("uponSanitizeAttribute", (node, data) => {
		const name = data.attrName;
		const tag = node.nodeName.toLowerCase();
		if (name.startsWith("on")) found.add("scripts");
		else if (URL_ATTRS.has(name)) {
			const link = LINK_TAGS.has(tag) || node.closest("math") !== null;
			if (name === "srcset" && !link) {
				const all = srcsetCandidates(data.attrValue);
				const kept = all.filter((c) => INLINE_URL.test(c));
				if (kept.length < all.length) found.add("remote files");
				// DOMPurify drops any data: srcset, and a forced keep skips its write, so set it here.
				data.keepAttr = data.forceKeepAttr = kept.length > 0;
				if (kept.length) (node as Element).setAttribute(name, kept.join(", "));
				return;
			}
			if (!link && INLINE_URL.test(data.attrValue)) return;
			data.keepAttr = false;
			if (link) found.add("links");
			else if (name !== "action") found.add("remote files");
		} else if (REMOTE_CSS.test(data.attrValue)) {
			if (name === "style") found.add("remote files");
			// In SVG paint attributes; anywhere else it is just text.
			else if (node.namespaceURI?.endsWith("/svg")) {
				data.keepAttr = false;
				found.add("remote files");
			}
		} else if (name === "type" && /^\s*file\s*$/i.test(data.attrValue)) {
			data.keepAttr = false;
			found.add("forms");
		}
	});
	purify = p;
	return p;
}

/**
 * The page as it may be drawn or saved. An empty sandbox and NO_FETCH still let a middle click on
 * a link open a tab, and a plain one navigate the frame, so links go, not only scripts.
 */
export function staticPage(source: string): StaticPage {
	const p = sanitizer();
	found = new Set();
	metaScheme = undefined;
	const root = p.sanitize(source, {
		WHOLE_DOCUMENT: true,
		RETURN_DOM: true,
		// No script ever runs, so an id cannot shadow anything; the page's own CSS may need it.
		SANITIZE_DOM: false,
		FORBID_TAGS: ["form", "video", "audio"],
		ADD_FORBID_CONTENTS: ["video", "audio"],
		// Diagrams reuse shapes with it; its href is held to this page by the hook.
		ADD_TAGS: ["use"],
	}) as HTMLElement | null;
	for (const entry of p.removed) {
		const part = "element" in entry && removedPart(entry.element);
		if (part) found.add(part);
	}
	const head = root?.querySelector("head");
	const body = root?.querySelector("body");
	if (head && metaScheme) {
		// Every meta tag goes, so its scheme stays as a rule any of the page's own beats.
		const rule = head.ownerDocument.createElement("style");
		rule.textContent = `:where(:root){color-scheme:${metaScheme}}`;
		head.prepend(rule);
	}
	const styled = !!root?.attributes.length || !!body?.attributes.length;
	return {
		html: styled
			? (root?.outerHTML ?? "")
			: (head?.innerHTML ?? "") + (body?.innerHTML ?? ""),
		leftOut: PARTS.filter((part) => found.has(part)),
	};
}

/** The one sentence that says so, or null when nothing was left out. */
export function leftOutText({ leftOut }: StaticPage): string | null {
	return leftOut.length
		? `Left out of this page: ${leftOut.join(", ")}.`
		: null;
}

/** The document inside the sandboxed frame, in the app and in a saved file. */
export const frameDoc = (page: StaticPage) => NO_FETCH + page.html;

/**
 * The scheme its frame stands in, over a `Canvas` background: a browser's plain white, as the
 * agent wrote it for, unless the app is dark and the page has a dark side of its own.
 */
export const pageScheme = (page: StaticPage, dark: boolean) =>
	dark && DARK_SIDE.test(page.html) ? "dark" : "light";

const escapeHtml = (text: string) =>
	text
		.replace(/&/g, "&amp;")
		.replace(/"/g, "&quot;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;");

/**
 * A page as a file that keeps the app's protection: the sandbox sits on a frame inside it, because
 * a policy in a meta tag cannot set one.
 */
export function savedPage(
	title: string,
	page: StaticPage,
	/** The app's theme, for the file around the page. */
	theme: { dark: boolean; style: string },
): string {
	const name = escapeHtml(title);
	const note = leftOutText(page);
	return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
${NO_FETCH}
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${name}</title>
${theme.style}
<style>html,body{height:100%;margin:0}body{display:flex;flex-direction:column}p{margin:0;padding:8px;font:13px system-ui,sans-serif}iframe{flex:1;min-height:0;width:100%;border:0;color-scheme:${pageScheme(page, theme.dark)};background:Canvas}</style>
</head>
<body>
${note ? `<p>${escapeHtml(note)}</p>\n` : ""}<iframe sandbox="" title="${name}" srcdoc="${escapeHtml(frameDoc(page))}"></iframe>
</body>
</html>
`;
}

/** Linux and macOS cap a name at 255 bytes, and a browser may add " (1)". */
const NAME_BYTES = 200;
const BIDI = /\p{Bidi_Control}/gu;

/** A file name any system takes, as close to the title as it allows. */
export function pageFileName(title: string): string {
	const clean = (text: string) =>
		sanitizeFilename(text, { replacement: " " }).replace(/\s+/g, " ").trim();
	let name = clean(title.replace(BIDI, ""));
	const bytes = new TextEncoder();
	while (bytes.encode(name).length > NAME_BYTES)
		name = [...name].slice(0, -1).join("").trim();
	return `${clean(name) || "page"}.html`;
}
