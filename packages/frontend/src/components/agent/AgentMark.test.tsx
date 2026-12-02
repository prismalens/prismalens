// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	HARNESS_IDS,
	HARNESS_REGISTRY,
	modelMaker,
} from "@prismalens/config/harness";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import { BRANDS, brandOf, brandUrl } from "@/assets/brands";
import { AgentMark, MakerMark } from "./AgentMark";

function render(node: React.ReactNode) {
	const host = document.createElement("div");
	act(() => createRoot(host).render(node));
	return host;
}

function drawn(node: React.ReactNode): HTMLElement | null {
	return render(node).firstElementChild as HTMLElement | null;
}

const snapshot = JSON.parse(
	readFileSync(
		join(
			process.cwd(),
			"../@prismalens/config/src/providers/model-makers.json",
		),
		"utf8",
	),
) as { makers: Record<string, unknown> };

const BRAND_DIR = join(process.cwd(), "src/assets/brands");
const art = (file: string) =>
	readFileSync(join(BRAND_DIR, `${file}.svg`), "utf8");
const SHIPPED = readdirSync(BRAND_DIR)
	.filter((f) => f.endsWith(".svg"))
	.map((f) => f.slice(0, -".svg".length))
	.sort();

/** A file's root viewBox and the drawn box `brand:optics` padded it from, as numbers. */
function boxes(file: string): { view: number[]; drawn: number[] | null } {
	const tag = art(file).match(/<svg [^>]*>/)?.[0] ?? "";
	const read = (name: string) =>
		tag
			.match(new RegExp(String.raw`\s${name}="([^"]*)"`))?.[1]
			?.trim()
			.split(/[\s,]+/)
			.map(Number) ?? null;
	return { view: read("viewBox") ?? [], drawn: read("data-optics-viewbox") };
}

function luminance(hex: string): number {
	const full =
		hex.length === 4
			? `#${hex
					.slice(1)
					.split("")
					.map((c) => c + c)
					.join("")}`
			: hex;
	const [r = 0, g = 0, b = 0] = [1, 3, 5].map((i) => {
		const c = Number.parseInt(full.slice(i, i + 2), 16) / 255;
		return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
	});
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: number, b: number): number {
	return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/** The colours an artwork paints with: its fills and gradient stops. */
function colours(svg: string): string[] {
	const named: Record<string, string> = { gold: "#FFD700", white: "#FFFFFF" };
	return Array.from(svg.matchAll(/(?:fill|stop-color)="([^"]+)"/g))
		.map((m) => m[1] ?? "")
		.filter((c) => c !== "none" && !c.startsWith("url("))
		.map((c) => named[c] ?? c);
}

/** A neutral oklch lightness L has luminance L cubed; the marks sit on surface 1 to 3. */
function surfaces(theme: "light" | "dark"): number[] {
	const tokens = readFileSync(
		join(process.cwd(), "src/styles/tokens.css"),
		"utf8",
	);
	return [1, 2, 3].map((n) => {
		const found = (
			tokens.match(
				new RegExp(String.raw`--surface-${n}:\s*oklch\([\d.]+`, "g"),
			) ?? []
		).map((m) => Number(m.replace(/^.*\(/, "")))[theme === "light" ? 0 : 1];
		if (found === undefined)
			throw new Error(`no --surface-${n} for the ${theme} theme`);
		return found ** 3;
	});
}

/** An owner's own colours decide the contrast (its orange on white is 2.7:1); 1.8:1 keeps every mark visible. */
const MIN_CONTRAST = 1.8;
const THEMES = ["light", "dark"] as const;

describe("AgentMark", () => {
	it("draws an agent's logo where one ships, and letters for the rest", () => {
		const lettered = {
			cursor: "CU",
			antigravity: "AG",
			copilot: "CP",
			kiro: "KR",
			grok: "GR",
			qwen: "QW",
			goose: "GO",
			local: "LA",
		} as Record<string, string>;
		expect(HARNESS_IDS.filter((id) => !brandOf(id))).toEqual([
			"cursor",
			"antigravity",
			"copilot",
			"kiro",
			"grok",
			"qwen",
			"goose",
			"local",
		]);
		expect(HARNESS_IDS.filter((id) => HARNESS_REGISTRY[id].mark)).toEqual([
			"cursor",
			"antigravity",
			"copilot",
			"kiro",
			"grok",
			"qwen",
			"goose",
			"local",
		]);
		const marks = HARNESS_IDS.map((id) => {
			const el = drawn(<AgentMark id={id} />);
			return [
				id,
				el?.getAttribute("data-brand") ?? el?.getAttribute("data-letters"),
			];
		});
		expect(marks).toEqual(
			HARNESS_IDS.map((id) => [id, lettered[id] ?? brandOf(id)?.id]),
		);
	});

	it.each(BRANDS.map((b) => b.id))(
		"draws %s's shipped files as they are: a plain background per theme, no scale, inset, fill or ink from the theme",
		(id) => {
			const brand = brandOf(id);
			if (!brand) throw new Error(`no brand ${id}`);
			const el = drawn(<MakerMark maker={modelMaker(id)} />) as HTMLElement;
			expect([
				el.getAttribute("data-testid"),
				el.getAttribute("data-brand"),
				el.getAttribute("data-scale"),
				el.style.getPropertyValue("--logo-light"),
				el.style.getPropertyValue("--logo-dark"),
				el.style.getPropertyValue("--logo-inset"),
			]).toEqual([
				"agent-logo",
				id,
				null,
				`url("${brandUrl(brand, "light")}")`,
				`url("${brandUrl(brand, "dark")}")`,
				"",
			]);
			const classes = el.className.split(/\s+/);
			expect(
				["bg-(image:--logo-light)", "dark:bg-(image:--logo-dark)"].filter(
					(c) => !classes.includes(c),
				),
			).toEqual([]);
			expect(classes.filter((c) => c.startsWith("after:"))).toEqual([]);
			expect(el.className).not.toMatch(/(^|\s)(text-|fill-|\[&_|\[--)/);
		},
	);

	it("pads every padded file's viewBox from its drawn box by 1/s around its centre, s from 0.85 to under 1", () => {
		const padded = SHIPPED.filter((f) => boxes(f).drawn);
		const off = padded.flatMap((f) => {
			const { view, drawn: box } = boxes(f);
			const [x = 0, y = 0, w = 0, h = 0] = box ?? [];
			const s = w / (view[2] ?? 0);
			const centred =
				Math.abs(view[0] + view[2] / 2 - (x + w / 2)) < 0.01 &&
				Math.abs(view[1] + view[3] / 2 - (y + h / 2)) < 0.01;
			const square = Math.abs(h / view[3] - s) < 0.001;
			return s >= 0.85 - 0.001 && s < 1 && centred && square ? [] : [f];
		});
		expect(padded.length).toBe(8);
		expect(off).toEqual([]);
	});

	it("pads codex-color to 0.85 of its box and leaves claude-spark unpadded", () => {
		expect([boxes("codex-color"), boxes("claude-spark")]).toEqual([
			{ view: [-2.118, -2.118, 28.235, 28.235], drawn: [0, 0, 24, 24] },
			{ view: [0, 0, 94, 94], drawn: null },
		]);
	});

	it("never pads a brand with an owner's minimum size (opencode)", () => {
		expect(
			["opencode-light", "opencode-dark"].map((f) => boxes(f).drawn),
		).toEqual([null, null]);
	});

	it("marks Claude Code with Claude's spark and Anthropic with its symbol, slate on light and ivory on dark, both from the press kit", () => {
		const press = (id: string) => {
			const b = brandOf(id);
			return [b?.files, b?.source];
		};
		expect([press("claude-code"), press("anthropic")]).toEqual([
			[
				{ light: "claude-spark", dark: "claude-spark" },
				"https://www.anthropic.com/press-kit",
			],
			[
				{ light: "anthropic-slate", dark: "anthropic-ivory" },
				"https://www.anthropic.com/press-kit",
			],
		]);
		expect([...new Set(colours(art("anthropic-slate")))]).toEqual(["#141413"]);
		expect([...new Set(colours(art("anthropic-ivory")))]).toEqual(["#FAF9F5"]);
		expect(
			readdirSync(BRAND_DIR).filter((f) =>
				[
					"claudecode-color.svg",
					"anthropic-light.svg",
					"anthropic-dark.svg",
				].includes(f),
			),
		).toEqual([]);
	});

	it.each(BRANDS.flatMap((b) => THEMES.map((t) => [b.id, t] as const)))(
		"ships %s's %s file with its own colours, none from the theme's ink",
		(id, theme) => {
			const file = brandOf(id)?.files[theme] ?? "";
			const svg = art(file);
			expect(svg.includes("currentColor"), file).toBe(false);
			expect(colours(svg), file).not.toEqual([]);
		},
	);

	it.each(BRANDS.flatMap((b) => THEMES.map((t) => [b.id, t] as const)))(
		"gives %s a variant legible on the %s theme: a colour at 1.8:1 on surfaces 1 to 3",
		(id, theme) => {
			const lums = colours(art(brandOf(id)?.files[theme] ?? "")).map(luminance);
			const worst = Math.min(
				...surfaces(theme).map((surface) =>
					Math.max(...lums.map((l) => contrast(l, surface))),
				),
			);
			expect(worst).toBeGreaterThanOrEqual(MIN_CONTRAST);
		},
	);

	it("gives a mark that publishes one ink per theme exactly these owners", () => {
		expect(
			BRANDS.filter((b) => b.files.light !== b.files.dark)
				.map((b) => b.id)
				.sort(),
		).toEqual([
			"anthropic",
			"moonshotai",
			"openai",
			"opencode",
			"openrouter",
			"xai",
		]);
	});

	it.each(
		BRANDS.filter((b) => b.files.light !== b.files.dark).map((b) => b.id),
	)("gives %s two files that differ only in their ink", (id) => {
		const { light, dark } = brandOf(id)?.files ?? { light: "", dark: "" };
		const mask = (f: string) =>
			art(f)
				.replace(/#[0-9a-fA-F]{6}/g, "#")
				.replace(/fill-opacity="[^"]+"/g, "");
		expect(mask(light)).toBe(mask(dark));
		expect(art(light)).not.toBe(art(dark));
	});

	it("draws OpenCode at its owner's 16 x 20 minimum", () => {
		const el = drawn(
			<AgentMark id="opencode" className="size-3.5" />,
		) as HTMLElement;
		expect(el.style.minWidth).toBe("16px");
		expect(el.style.minHeight).toBe("20px");
	});

	it.each([...HARNESS_IDS, "unknown-agent"])(
		"hides %s's mark from assistive tech",
		(id) => {
			expect(drawn(<AgentMark id={id} />)?.getAttribute("aria-hidden")).toBe(
				"true",
			);
		},
	);

	it("gives an unknown agent letters from its id, not a generic glyph", () => {
		expect(
			drawn(<AgentMark id="unknown-agent" />)?.getAttribute("data-letters"),
		).toBe("UA");
	});
});

describe("MakerMark", () => {
	it("leaves letters only to the makers with no published logo", () => {
		expect(
			Object.keys(snapshot.makers)
				.filter((id) => !brandOf(id))
				.sort(),
		).toEqual([
			"inclusionai",
			"meituan",
			"recursive",
			"reflection",
			"thinkingmachines",
			"xiaomi",
		]);
	});

	it("tiles a maker with no logo by its snapshot letters", () => {
		expect(
			drawn(<MakerMark maker={modelMaker("xiaomi")} />)?.getAttribute(
				"data-letters",
			),
		).toBe("XI");
	});

	it("draws the logo of a maker that has one", () => {
		expect(
			drawn(<MakerMark maker={modelMaker("zhipuai")} />)?.getAttribute(
				"data-brand",
			),
		).toBe("zhipuai");
	});

	it("tiles an unknown maker with a question mark", () => {
		expect(
			drawn(<MakerMark maker={null} />)?.getAttribute("data-letters"),
		).toBe("?");
	});
});
