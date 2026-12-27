// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { readFileSync } from "node:fs";
import type { Plugin } from "vite";
import { HEAD_SCRIPTS } from "./src/lib/head-scripts.ts";

const CHARSET = '<meta charset="utf-8" />';
const BOOT = '<div id="boot">';
const FRAME = new URL(
	"./src/components/shell/boot-frame.html",
	import.meta.url,
);

const after = (html: string, mark: string, put: string) => {
	const at = html.indexOf(mark);
	if (at < 0) throw new Error(`index.html has no ${mark}`);
	const end = at + mark.length;
	return html.slice(0, end) + put + html.slice(end);
};

/**
 * What index.html shows and does before any module runs. The head scripts follow the charset,
 * ahead of every file the page asks for, so the landing page's API calls never queue behind
 * them on HTTP/1.1's six connections (#1101).
 */
export function firstFrame(html: string, frame: string): string {
	const scripts = HEAD_SCRIPTS.map((s) => `<script>${s}</script>`).join("");
	return after(after(html, CHARSET, scripts), BOOT, frame.trim());
}

export function htmlFirstFrame(): Plugin {
	return {
		name: "prismalens:html-first-frame",
		// After Vite's own pass, which would otherwise treat an inline script as source.
		transformIndexHtml: {
			order: "post",
			handler: (html) => firstFrame(html, readFileSync(FRAME, "utf8")),
		},
	};
}
