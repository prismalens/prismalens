// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Colour roles from two inputs, a canvas tint and an accent; `scripts/role-tokens.ts` writes them
 * into tokens.css. A role owns its lightness and takes only hue and chroma from its input, so any
 * pair keeps the height ladder and AA contrast (`role-contrast.ts`).
 */

export interface Oklch {
	l: number;
	c: number;
	h: number;
	a?: number;
}

export type Mode = "light" | "dark";

/** What a theme chooses. Lightness is ignored: each role sets its own. */
export interface ThemeInputs {
	canvas: Oklch;
	accent: Oklch;
}

/** Relief, the default look: a slate canvas and a petrol accent. */
export const RELIEF: ThemeInputs = {
	canvas: { l: 0.975, c: 0.004, h: 235 },
	accent: { l: 0.47, c: 0.11, h: 228 },
};

/** Caps on the inputs' chroma, so a vivid pick still gives neutral surfaces and a calm accent. */
const CANVAS_C_MAX = 0.008;
const ACCENT_C_MAX = 0.14;

/**
 * One colour: its source, its lightness, a multiple of the source's chroma, a hue offset and
 * an alpha. `none` is achromatic, and its third field is the chroma itself.
 */
type Recipe = readonly [
	from: "canvas" | "accent" | "none",
	l: number,
	c: number,
	dh?: number,
	a?: number,
];

/** Status hues mean the same in every theme, so they are fixed, not derived. */
type Fixed = readonly [l: number, c: number, h: number];

const ink = (a: number): Recipe => ["canvas", 0.25, 7.5, 0, a];
const white = (a: number): Recipe => ["none", 1, 0, 0, a];
const black = (a: number): Recipe => ["none", 0, 0, 0, a];

/** Each role, per mode. A string is a reference to another token. */
const ROLES: Record<Mode, Record<string, Recipe | Fixed | string>> = {
	light: {
		canvas: ["canvas", 0.975, 1],
		"surface-1": ["canvas", 0.965, 1.25],
		"surface-2": ["none", 1, 0],
		"surface-3": ["canvas", 0.935, 1.75],
		"surface-4": ["canvas", 0.89, 2.25],
		track: ["canvas", 0.87, 2.5],
		// Held at 3:1 on canvas, surface-2 and surface-3: it alone shows an off switch or empty checkbox.
		"control-edge": ["canvas", 0.6, 2.5],
		well: ["canvas", 0.943, 1.75],
		sidebar: ["canvas", 0.96, 1.5],
		hairline: ink(0.09),
		scrim: ink(0.22),
		glass: white(0.8),
		"text-1": ["canvas", 0.21, 3.75, 5],
		"text-2": ["canvas", 0.43, 3.5, 5],
		"text-3": ["canvas", 0.48, 3.25, 5],
		accent: ["accent", 0.47, 1],
		"accent-solid": ["accent", 0.47, 1],
		"accent-hover": ["accent", 0.42, 1],
		"accent-fg": ["none", 0.99, 0],
		"accent-tint": ["accent", 0.47, 1, 0, 0.1],
		focus: ["accent", 0.55, 1.18],
		"row-hover": ink(0.05),
		"row-selected": ["accent", 0.47, 1, 0, 0.11],
		control: ["none", 1, 0],
		"control-hover": ["canvas", 0.982, 1],
		danger: [0.5, 0.22, 27],
		"danger-solid": [0.52, 0.22, 27],
		"danger-hover": [0.46, 0.2, 27],
		"danger-fg": ["none", 0.99, 0],
		live: [0.46, 0.11, 195],
		ok: [0.44, 0.14, 160],
		warn: [0.47, 0.15, 75],
		"warn-icon": [0.62, 0.16, 62],
		info: [0.47, 0.14, 250],
		done: [0.47, 0.17, 305],
		neutral: ["canvas", 0.47, 1],
		"sev-critical": "danger",
		"sev-high": [0.52, 0.17, 50],
		// Agent identity on usage meters and charts, by registry brand; never a state.
		"brand-claude-code": [0.6, 0.13, 42],
		"brand-codex": [0.33, 0.015, 250],
		"brand-antigravity": [0.52, 0.18, 285],
		"brand-opencode": [0.55, 0.12, 245],
		"brand-cursor": [0.42, 0.01, 250],
		"brand-grok": [0.45, 0.01, 250],
		"brand-copilot": [0.5, 0.15, 300],
		"sev-medium": "warn",
		"sev-low": [0.5, 0.13, 250],
		"sev-info": "text-3",
	},
	dark: {
		canvas: ["canvas", 0.185, 3, 5],
		"surface-1": ["canvas", 0.205, 3.25, 5],
		"surface-2": ["canvas", 0.235, 3.5, 5],
		"surface-3": ["canvas", 0.275, 3.75, 5],
		"surface-4": ["canvas", 0.325, 4, 5],
		track: "surface-4",
		"control-edge": ["canvas", 0.56, 4, 5],
		well: ["canvas", 0.155, 2.75, 5],
		sidebar: ["canvas", 0.17, 3, 5],
		hairline: white(0.07),
		scrim: ["canvas", 0.08, 5, 5, 0.5],
		glass: ["canvas", 0.235, 3.5, 5, 0.8],
		"text-1": ["canvas", 0.955, 1.5, 5],
		"text-2": ["canvas", 0.79, 3, 5],
		"text-3": ["canvas", 0.71, 3, 5],
		accent: ["accent", 0.8, 0.91, -6],
		"accent-solid": ["accent", 0.74, 0.91, -6],
		"accent-hover": ["accent", 0.79, 0.865, -6],
		"accent-fg": ["canvas", 0.2, 7.5],
		"accent-tint": ["accent", 0.74, 0.91, -6, 0.14],
		focus: "accent",
		"row-hover": white(0.05),
		"row-selected": ["accent", 0.74, 0.91, -6, 0.15],
		control: white(0.065),
		"control-hover": white(0.1),
		danger: [0.7, 0.19, 25],
		"danger-solid": [0.55, 0.19, 25],
		"danger-hover": [0.5, 0.18, 25],
		"danger-fg": ["none", 0.99, 0],
		live: [0.78, 0.12, 195],
		ok: [0.76, 0.14, 160],
		warn: [0.8, 0.14, 80],
		"warn-icon": "warn",
		info: [0.76, 0.12, 250],
		done: [0.76, 0.14, 305],
		neutral: ["canvas", 0.74, 1],
		"sev-critical": "danger",
		"sev-high": [0.75, 0.16, 50],
		"brand-claude-code": [0.72, 0.12, 45],
		"brand-codex": [0.9, 0.008, 250],
		"brand-antigravity": [0.7, 0.14, 285],
		"brand-opencode": [0.74, 0.11, 240],
		"brand-cursor": [0.8, 0.01, 250],
		"brand-grok": [0.78, 0.01, 250],
		"brand-copilot": [0.72, 0.13, 300],
		"sev-medium": "warn",
		"sev-low": [0.72, 0.12, 250],
		"sev-info": "text-3",
	},
};

/** Shadows, from the same recipes; each one's 1px ring is part of the shadow, not an edge. */
const SHADOWS: Record<
	Mode,
	Record<string, readonly (readonly [string, Recipe])[]>
> = {
	light: {
		"shadow-raised": [
			["0 0 0 1px", ink(0.07)],
			["0 1px 2px -1px", ink(0.14)],
			["0 4px 10px -2px", ink(0.08)],
		],
		"shadow-float": [
			["0 0 0 1px", ink(0.09)],
			["0 6px 12px -6px", ink(0.16)],
			["0 20px 36px -12px", ink(0.22)],
		],
		"shadow-outline": [["inset 0 0 0 1px", ink(0.14)]],
		"shadow-inset": [
			["inset 0 1px 2px", ink(0.1)],
			["inset 0 0 0 1px", ink(0.05)],
		],
		"shadow-button": [
			["0 0 0 1px", ink(0.14)],
			["0 1px 2px", ink(0.09)],
		],
		"shadow-primary": [
			["inset 0 1px 0", white(0.18)],
			["0 0 0 1px", ["accent", 0.4, 0.91]],
			["0 1px 2px", ink(0.25)],
			["0 3px 8px -3px", ["accent", 0.4, 0.91, 0, 0.4]],
		],
	},
	dark: {
		"shadow-raised": [
			["inset 0 1px 0", white(0.06)],
			["0 0 0 1px", white(0.08)],
			["0 2px 4px", black(0.35)],
			["0 6px 14px -4px", black(0.35)],
		],
		"shadow-float": [
			["inset 0 1px 0", white(0.08)],
			["0 0 0 1px", white(0.1)],
			["0 4px 10px", black(0.35)],
			["0 20px 40px -10px", black(0.6)],
		],
		"shadow-outline": [["inset 0 0 0 1px", white(0.13)]],
		"shadow-inset": [
			["inset 0 1px 3px", black(0.35)],
			["inset 0 0 0 1px", white(0.03)],
		],
		"shadow-button": [
			["inset 0 1px 0", white(0.06)],
			["0 0 0 1px", white(0.1)],
		],
		"shadow-primary": [
			["inset 0 1px 0", white(0.3)],
			["inset 0 -1px 0", ["accent", 0.3, 0.727, 2, 0.3]],
			["0 1px 2px", black(0.45)],
			["0 6px 14px -6px", ["accent", 0.6, 0.91, -6, 0.45]],
		],
	},
};

const isFixed = (v: Recipe | Fixed): v is Fixed => typeof v[0] === "number";

function resolve(v: Recipe | Fixed, inputs: ThemeInputs): Oklch {
	if (isFixed(v)) return { l: v[0], c: v[1], h: v[2] };
	const [from, l, c, dh = 0, a] = v;
	const color: Oklch =
		from === "none"
			? { l, c, h: 0 }
			: {
					l,
					c:
						Math.min(
							inputs[from].c,
							from === "canvas" ? CANVAS_C_MAX : ACCENT_C_MAX,
						) * c,
					h: (((inputs[from].h + dh) % 360) + 360) % 360,
				};
	return a === undefined ? color : { ...color, a };
}

/** Every colour role for a mode and pair of inputs, references followed. */
export function deriveRoles(
	mode: Mode,
	inputs: ThemeInputs = RELIEF,
): Record<string, Oklch> {
	const table = ROLES[mode];
	const out: Record<string, Oklch> = {};
	const get = (k: string): Oklch => {
		const v = table[k];
		if (v === undefined) throw new Error(`no colour role "${k}" in ${mode}`);
		return typeof v === "string" ? get(v) : resolve(v, inputs);
	};
	for (const k of Object.keys(table)) out[k] = get(k);
	return out;
}

const num = (n: number) => String(Math.round(n * 1000) / 1000);

export function oklchCss({ l, c, h, a }: Oklch): string {
	const base = `${num(l)} ${num(c)} ${num(c === 0 ? 0 : h)}`;
	return `oklch(${a === undefined ? base : `${base} / ${num(a)}`})`;
}

/** The custom properties `tokens.css` declares for a mode: colours, then shadows. */
export function roleDeclarations(
	mode: Mode,
	inputs: ThemeInputs = RELIEF,
): [string, string][] {
	const colours = Object.entries(ROLES[mode]).map(
		([k, v]): [string, string] => [
			k,
			typeof v === "string" ? `var(--${v})` : oklchCss(resolve(v, inputs)),
		],
	);
	const shadows = Object.entries(SHADOWS[mode]).map(
		([k, layers]): [string, string] => [
			k,
			layers
				.map(([geo, r]) => `${geo} ${oklchCss(resolve(r, inputs))}`)
				.join(", "),
		],
	);
	return [...colours, ...shadows];
}

/** The generated block of `tokens.css`, both modes. */
export function roleCss(inputs: ThemeInputs = RELIEF): string {
	const block = (selector: string, mode: Mode) =>
		`${selector} {\n${roleDeclarations(mode, inputs)
			.map(([k, v]) => `\t--${k}: ${v};`)
			.join("\n")}\n}`;
	return `${block(":root", "light")}\n\n${block(".dark", "dark")}`;
}
