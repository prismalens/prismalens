// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { readFileSync } from "node:fs";
import type { Plugin } from "vite";
import { HEAD_SCRIPTS } from "./src/lib/head-scripts.ts";

const CHARSET = '<meta charset="utf-8" />';
const BOOT = '<div id="boot">';
const shell = (file: string) =>
	readFileSync(
		new URL(`./src/components/shell/${file}`, import.meta.url),
		"utf8",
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
export function firstFrame(html: string, frame: string, fault: string): string {
	const scripts = HEAD_SCRIPTS.map((s) => `<script>${s}</script>`).join("");
	const boot = `${frame.trim()}<template id="boot-fault">${fault.trim()}</template>`;
	return after(after(html, CHARSET, scripts), BOOT, boot);
}

export function htmlFirstFrame(): Plugin {
	return {
		name: "prismalens:html-first-frame",
		// After Vite's own pass, which would otherwise treat an inline script as source.
		transformIndexHtml: {
			order: "post",
			handler: (html) =>
				firstFrame(html, shell("boot-frame.html"), shell("boot-fault.html")),
		},
	};
}
