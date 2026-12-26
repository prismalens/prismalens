// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Agent and integration artwork comes from each owner's source below.
const FILES = import.meta.glob<string>("./brands/*.svg", {
	eager: true,
	query: "?no-inline",
	import: "default",
});

export interface Brand {
	/** The id of the agent (`claude-code`) or integration (`github`) it marks. */
	id: string;
	/** The file's basename under `./brands`, without `.svg`, per theme. */
	files: { light: string; dark: string };
	/** The page or file the artwork came from. */
	source: string;
	/** The smallest size its owner allows, in px. */
	min?: { width: number; height: number };
	verbatim?: boolean;
	backgroundSize?: string;
	clearSpace?: number;
}

const PRESS_KIT = "https://www.anthropic.com/press-kit";

// Primer supplies distinct paths at 16 and 24 px. See NOTICE for the MIT licence.
const octicons = import.meta.glob<string>("./octicons/*.svg", {
	eager: true,
	query: "?no-inline",
	import: "default",
});
export function octiconUrl(brand: string, size: 16 | 24) {
	return octicons[`./octicons/${brand}-${size}.svg`];
}

const blossom = {
	files: { light: "codex-knot", dark: "codex-white" },
	verbatim: true,
	source: "https://cdn.openai.com/brand/openai-logos.zip",
	// The 716-unit canvas includes clear space around a 354.67-unit symbol.
	backgroundSize: "194%",
	clearSpace: 8,
};
const grok = {
	files: { light: "grok", dark: "grok" },
	verbatim: true,
	source: "https://grok.com/grok-marketing-site/favicon.svg",
};

export const BRANDS: readonly Brand[] = [
	{
		id: "claude-code",
		files: { light: "claude-spark", dark: "claude-spark" },
		verbatim: true,
		source: PRESS_KIT,
	},
	{ id: "codex", ...blossom },
	{ id: "cursor", ...grok },
	{ id: "grok", ...grok },
	{
		id: "antigravity",
		files: { light: "ag", dark: "ag" },
		verbatim: true,
		source:
			"https://antigravity.google/assets/image/brand/antigravity-icon__full-color.svg",
	},
	{
		id: "github",
		files: { light: "github-light", dark: "github-dark" },
		verbatim: true,
		source: "https://brand.github.com/GitHub_Logos.zip",
	},
	{
		id: "git",
		files: { light: "git", dark: "git" },
		verbatim: true,
		source: "https://git-scm.com/downloads/logos",
	},
	{
		id: "vscode",
		files: { light: "vscode", dark: "vscode" },
		verbatim: true,
		source:
			"https://code.visualstudio.com/assets/branding/visual-studio-code-icons.zip",
	},
	{
		id: "windows-terminal",
		files: { light: "windows-terminal", dark: "windows-terminal" },
		verbatim: true,
		source:
			"https://github.com/microsoft/terminal/blob/main/res/terminal/Terminal.svg",
	},
	{
		id: "opencode",
		files: { light: "opencode-light", dark: "opencode-dark" },
		source:
			"https://opencode.ai/brand/files/opencode-logo-transparent-light.svg",
		min: { width: 16, height: 20 },
	},
];

const BY_ID = new Map(BRANDS.map((b) => [b.id, b]));

export function brandOf(id: string | null | undefined): Brand | undefined {
	return id ? BY_ID.get(id) : undefined;
}

/** The shipped file's URL for one theme. */
export function brandUrl(brand: Brand, theme: "light" | "dark"): string {
	const url = FILES[`./brands/${brand.files[theme]}.svg`];
	if (!url) throw new Error(`no brand file ${brand.files[theme]}.svg`);
	return url;
}
