// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
	deriveRoles,
	oklchCss,
	RELIEF,
	roleCss,
	roleDeclarations,
	type ThemeInputs,
} from "./colors";
import { contrastTable } from "./role-contrast";

const pickCss = (
	roles: ReturnType<typeof deriveRoles>,
	keys: readonly string[],
) => Object.fromEntries(keys.map((k) => [k, oklchCss(roles[k])]));

const squash = (s: string) =>
	s
		.replace(/\s+/g, " ")
		.replace(/\s*([(),:;{}])\s*/g, "$1")
		.trim();

describe("Relief colour roles", () => {
	it("defines RELIEF with the slate canvas and petrol accent", () => {
		expect(RELIEF).toEqual({
			canvas: { l: 0.975, c: 0.004, h: 235 },
			accent: { l: 0.47, c: 0.11, h: 228 },
		});
	});

	it("derives the ruled light roles for RELIEF", () => {
		const roles = deriveRoles("light");
		expect(
			pickCss(roles, [
				"canvas",
				"surface-1",
				"surface-2",
				"surface-3",
				"surface-4",
				"well",
				"sidebar",
				"text-1",
				"text-3",
				"accent",
				"accent-hover",
				"focus",
				"row-selected",
				"sev-high",
			]),
		).toEqual({
			canvas: "oklch(0.975 0.004 235)",
			"surface-1": "oklch(0.965 0.005 235)",
			"surface-2": "oklch(1 0 0)",
			"surface-3": "oklch(0.935 0.007 235)",
			"surface-4": "oklch(0.89 0.009 235)",
			well: "oklch(0.943 0.007 235)",
			sidebar: "oklch(0.96 0.006 235)",
			"text-1": "oklch(0.21 0.015 240)",
			"text-3": "oklch(0.48 0.013 240)",
			accent: "oklch(0.47 0.11 228)",
			"accent-hover": "oklch(0.42 0.11 228)",
			focus: "oklch(0.55 0.13 228)",
			"row-selected": "oklch(0.47 0.11 228 / 0.11)",
			"sev-high": "oklch(0.52 0.17 50)",
		});
	});

	it("derives the ruled dark roles for RELIEF", () => {
		const roles = deriveRoles("dark");
		expect(
			pickCss(roles, [
				"canvas",
				"surface-1",
				"surface-2",
				"surface-3",
				"surface-4",
				"well",
				"sidebar",
				"text-1",
				"text-3",
				"accent",
				"accent-solid",
				"accent-fg",
			]),
		).toEqual({
			canvas: "oklch(0.185 0.012 240)",
			"surface-1": "oklch(0.205 0.013 240)",
			"surface-2": "oklch(0.235 0.014 240)",
			"surface-3": "oklch(0.275 0.015 240)",
			"surface-4": "oklch(0.325 0.016 240)",
			well: "oklch(0.155 0.011 240)",
			sidebar: "oklch(0.17 0.012 240)",
			"text-1": "oklch(0.955 0.006 240)",
			"text-3": "oklch(0.71 0.012 240)",
			accent: "oklch(0.8 0.1 222)",
			"accent-solid": "oklch(0.74 0.1 222)",
			"accent-fg": "oklch(0.2 0.03 235)",
		});
	});

	it("derives danger-fg as oklch(0.99 0 0) in both light and dark modes", () => {
		const lightFg = deriveRoles("light")["danger-fg"];
		const darkFg = deriveRoles("dark")["danger-fg"];
		expect(lightFg && oklchCss(lightFg)).toBe("oklch(0.99 0 0)");
		expect(darkFg && oklchCss(darkFg)).toBe("oklch(0.99 0 0)");
	});

	it("derives danger-hover as oklch(0.46 0.2 27) in light and oklch(0.5 0.18 25) in dark mode", () => {
		const lightHover = deriveRoles("light")["danger-hover"];
		const darkHover = deriveRoles("dark")["danger-hover"];
		expect(lightHover && oklchCss(lightHover)).toBe("oklch(0.46 0.2 27)");
		expect(darkHover && oklchCss(darkHover)).toBe("oklch(0.5 0.18 25)");
	});

	it("caps input chroma at 0.008 for canvas and 0.14 for accent while keeping role lightness", () => {
		const vivid: ThemeInputs = {
			canvas: { l: 0.1, c: 0.25, h: 120 },
			accent: { l: 0.9, c: 0.35, h: 300 },
		};
		const light = deriveRoles("light", vivid);
		expect(oklchCss(light.canvas)).toBe("oklch(0.975 0.008 120)");
		expect(oklchCss(light.accent)).toBe("oklch(0.47 0.14 300)");
	});
});

describe("throwaway theme pair invariants", () => {
	const throwaway: ThemeInputs = {
		canvas: { l: 0.5, c: 0.006, h: 40 },
		accent: { l: 0.5, c: 0.12, h: 150 },
	};

	it("keeps the surface height ladder by lightness in both light and dark modes", () => {
		const light = deriveRoles("light", throwaway);
		expect(light.well.l).toBeLessThan(light.canvas.l);
		expect(light.canvas.l).toBeLessThan(light["surface-2"].l);
		expect(light["surface-4"].l).toBeLessThan(light["surface-3"].l);
		expect(light["surface-3"].l).toBeLessThan(light["surface-1"].l);
		expect(light["surface-1"].l).toBeLessThan(light.canvas.l);

		const dark = deriveRoles("dark", throwaway);
		expect(dark.well.l).toBeLessThan(dark.sidebar.l);
		expect(dark.sidebar.l).toBeLessThan(dark.canvas.l);
		expect(dark.canvas.l).toBeLessThan(dark["surface-1"].l);
		expect(dark["surface-1"].l).toBeLessThan(dark["surface-2"].l);
		expect(dark["surface-2"].l).toBeLessThan(dark["surface-3"].l);
		expect(dark["surface-3"].l).toBeLessThan(dark["surface-4"].l);
	});

	it("passes every contrastTable row in both light and dark modes", () => {
		const lightRows = contrastTable("light", throwaway);
		const darkRows = contrastTable("dark", throwaway);
		expect(lightRows.length).toBe(34);
		expect(darkRows.length).toBe(34);
		expect(lightRows.filter((r) => !r.pass).map((r) => r.pair)).toEqual([]);
		expect(darkRows.filter((r) => !r.pass).map((r) => r.pair)).toEqual([]);
	});

	it("takes canvas hue 40 and accent hue 150 in light mode while owning lightness", () => {
		const light = deriveRoles("light", throwaway);
		expect(light.canvas.h).toBe(40);
		expect(light["surface-1"].h).toBe(40);
		expect(light.well.h).toBe(40);
		expect(light.accent.h).toBe(150);
		expect(light["accent-hover"].h).toBe(150);
		expect(light.focus.h).toBe(150);
		expect(light.canvas.l).toBe(0.975);
		expect(light.accent.l).toBe(0.47);
	});
});

describe("tokens.css roles block", () => {
	it("matches roleCss() ignoring whitespace and includes reference and shadow declarations", () => {
		const BEGIN =
			"/* roles:begin, written by scripts/role-tokens.ts from styles/colors.ts */";
		const END = "/* roles:end */";
		const css = readFileSync(resolve(__dirname, "tokens.css"), "utf8");
		const at = css.indexOf(BEGIN);
		const to = css.indexOf(END);
		expect(at).toBeGreaterThan(-1);
		expect(to).toBeGreaterThan(at);
		expect(squash(css.slice(at + BEGIN.length, to))).toBe(squash(roleCss()));

		const lightDecls = Object.fromEntries(roleDeclarations("light"));
		expect(lightDecls["sev-critical"]).toBe("var(--danger)");
		expect(lightDecls["shadow-raised"]).toBe(
			"0 0 0 1px oklch(0.25 0.03 235 / 0.07), 0 1px 2px -1px oklch(0.25 0.03 235 / 0.14), 0 4px 10px -2px oklch(0.25 0.03 235 / 0.08)",
		);
	});

	it("passes scripts/role-tokens.ts --check", () => {
		const out = execFileSync("node", ["scripts/role-tokens.ts", "--check"], {
			cwd: resolve(__dirname, "../.."),
			encoding: "utf8",
		});
		expect(out.trim()).toBe(
			"ok   tokens.css colour roles match styles/colors.ts",
		);
	});
});
