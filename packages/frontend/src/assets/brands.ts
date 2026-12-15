// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Every agent and model maker with a published mark, drawn as shipped: no fill is set in CSS.
 * The files in `./brands` come from the owners' own pages or from @lobehub/icons-static-svg
 * 1.106.0 (MIT), whose colour variants keep each owner's colours; `source` is where each came from.
 * An owner that publishes one ink per theme has a `-light` and a `-dark` file. `pnpm brand:optics`
 * pads each file's viewBox so every mark carries the same ink.
 */
const FILES = import.meta.glob<string>("./brands/*.svg", {
	eager: true,
	query: "?no-inline",
	import: "default",
});

export interface Brand {
	/** The id of the agent (`claude-code`) or model maker or provider (`anthropic`) it marks. */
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

const LOBE = "https://unpkg.com/@lobehub/icons-static-svg@1.106.0/icons";
const lobe = (id: string, file: string, ink = false): Brand => ({
	id,
	files: ink
		? { light: `${file}-light`, dark: `${file}-dark` }
		: { light: file, dark: file },
	source: `${LOBE}/${file}.svg`,
});

/** Anthropic's own marks, from its press kit: Claude's spark for Claude Code, the symbol for the maker. */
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
		id: "opencode",
		files: { light: "opencode-light", dark: "opencode-dark" },
		source:
			"https://opencode.ai/brand/files/opencode-logo-transparent-light.svg",
		min: { width: 16, height: 20 },
	},
	{
		id: "anthropic",
		files: { light: "anthropic-slate", dark: "anthropic-ivory" },
		source: PRESS_KIT,
	},
	{ id: "openai", ...blossom },
	lobe("google", "google-color"),
	lobe("deepseek", "deepseek-color"),
	lobe("mistral", "mistral-color"),
	lobe("xai", "xai", true),
	lobe("meta", "meta-color"),
	lobe("alibaba", "alibaba-color"),
	lobe("moonshotai", "moonshot", true),
	lobe("zhipuai", "zhipu-color"),
	{
		id: "openrouter",
		files: { light: "openrouter-light", dark: "openrouter-dark" },
		source: "https://openrouter.ai/brand/v2/openrouter-light.svg",
	},
	lobe("nvidia", "nvidia-color"),
	lobe("cohere", "cohere-color"),
	lobe("minimax", "minimax-color"),
	lobe("stepfun", "stepfun-color"),
	lobe("tencent", "tencent-color"),
	lobe("poolside", "poolside-color"),
	lobe("arcee-ai", "arcee-color"),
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
