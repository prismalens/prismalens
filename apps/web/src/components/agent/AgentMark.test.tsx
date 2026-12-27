// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { HARNESS_IDS, HARNESS_REGISTRY } from "@prismalens/wire/config/harness";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import { BRANDS, brandOf, brandUrl } from "@/assets/brands";
import type { MarkSize } from "@/components/shared/mark-size";
import { AgentMark, Logo, RegistryMark } from "./AgentMark";

function render(node: React.ReactNode) {
	const host = document.createElement("div");
	act(() => createRoot(host).render(node));
	return host;
}

function drawn(node: React.ReactNode): HTMLElement | null {
	return render(node).firstElementChild as HTMLElement | null;
}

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

/** The colours an artwork paints with: its fills and gradient stops, excluding clipPath/mask definitions. */
function colours(svg: string): string[] {
	const named: Record<string, string> = {
		black: "#000000",
		gold: "#FFD700",
		white: "#FFFFFF",
	};
	const painted = svg
		.replace(/<clipPath\b[\s\S]*?<\/clipPath>/g, "")
		.replace(/<mask\b[\s\S]*?<\/mask>/g, "");
	return Array.from(painted.matchAll(/(?:fill|stop-color)="([^"]+)"/g))
		.map((m) => m[1] ?? "")
		.filter((c) => c !== "none" && !c.startsWith("url("))
		.map((c) => named[c.toLowerCase()] ?? c);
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
	it("draws an agent's logo where one ships, and letters only for local", () => {
		expect(HARNESS_IDS.filter((id) => HARNESS_REGISTRY[id].mark)).toEqual([
			"local",
		]);
		const marks = HARNESS_IDS.map((id) => {
			const el = drawn(<AgentMark id={id} size="page" />);
			return [
				id,
				el?.getAttribute("data-brand") ?? el?.getAttribute("data-letters"),
			];
		});
		expect(marks).toEqual(
			HARNESS_IDS.map((id) => [id, id === "local" ? "LA" : id]),
		);
	});

	it("ships the approved brand files for codex, cursor, grok, antigravity, github, and git", () => {
		expect([
			brandOf("codex")?.files,
			brandOf("cursor")?.files,
			brandOf("grok")?.files,
			brandOf("antigravity")?.files,
			brandOf("github")?.files,
			brandOf("git")?.files,
		]).toEqual([
			{ light: "codex-knot", dark: "codex-white" },
			{ light: "grok", dark: "grok" },
			{ light: "grok", dark: "grok" },
			{ light: "ag", dark: "ag" },
			{ light: "github-light", dark: "github-dark" },
			{ light: "git", dark: "git" },
		]);
	});

	it.each(BRANDS.map((b) => b.id))(
		"draws %s's shipped files as they are: a plain background per theme, no scale, inset, fill or ink from the theme",
		(id) => {
			const brand = brandOf(id);
			if (!brand) throw new Error(`no brand ${id}`);
			const el = drawn(<Logo brand={brand} size="page" />) as HTMLElement;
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

	it("keeps every approved brand SVG byte-identical to SHA256SUMS", () => {
		const approved: Record<string, string> = {
			ag: "D775965EA1F8060538C15F758A3E22487317211FCB6051333B5E023F35AA726F",
			"claude-spark":
				"E55041F3C8B6CD7DE207E04A0EC50414B4A9614BF455BA66383AA68C3B6DC089",
			"codex-knot":
				"75C1E9FFFA5E8C437BEC1D67197A73992BCA45D166C6FF23215185DEA8FAE92A",
			"codex-white":
				"01D158767C4EEC0E47BD617E67759C33DA0ACCD1438BE1A8D29DFDB99CE87285",
			git: "1080A5430EDB6278DC03E4B04EFC16C8BED5B943408D648AD721A28836814220",
			"github-dark":
				"CCD84C89B1056345608FC3489357F8ACC7397E49A3CDC2D418B6C8016911D47B",
			"github-light":
				"693D7ABE6F899646CC2E96856723B45E95F71885A54910B2749F6DECDF7E1EE1",
			grok: "C3DB0DFAF760B702B8490C6CBEFE07FD8BFE00DB43CAE6A0ACCCF768F44D6179",
			"opencode-dark":
				"329237DCC845D7B8EC206F4F3A5EEE1C0B9F6CA51D01A9CB62C62F591B2CCAC0",
			"opencode-light":
				"E3C8CA3E0B0DD63A83C21482CBE6473FE8DA815B7A666DF88E445503C5A10E18",
		};
		const actual = Object.fromEntries(
			Object.keys(approved).map((file) => [
				file,
				createHash("sha256")
					.update(readFileSync(join(BRAND_DIR, `${file}.svg`)))
					.digest("hex")
					.toUpperCase(),
			]),
		);
		expect(actual).toEqual(approved);
	});

	it("replaces codex-color with codex-knot and codex-white, and leaves claude-spark unpadded", () => {
		expect(SHIPPED).not.toContain("codex-color");
		expect(SHIPPED).toContain("codex-knot");
		expect(SHIPPED).toContain("codex-white");
		expect(boxes("claude-spark")).toEqual({
			view: [0, 0, 94, 94],
			drawn: null,
		});
	});

	it("leaves OpenCode's canvas as its owner drew it", () => {
		expect(
			["opencode-light", "opencode-dark"].map((f) => boxes(f).drawn),
		).toEqual([null, null]);
	});

	it("marks Claude Code with the spark from the press kit", () => {
		expect(brandOf("claude-code")).toMatchObject({
			files: { light: "claude-spark", dark: "claude-spark" },
			source: "https://www.anthropic.com/press-kit",
		});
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
		).toEqual(["codex", "github", "opencode"]);
	});

	it.each(
		BRANDS.filter((b) => b.files.light !== b.files.dark).map((b) => b.id),
	)("gives %s two files that differ only in their ink", (id) => {
		const { light, dark } = brandOf(id)?.files ?? { light: "", dark: "" };
		const mask = (f: string) => {
			let svg = art(f)
				.replace(/\r\n/g, "\n")
				.replace(/#[0-9a-fA-F]{6}/g, "#")
				.replace(/(fill|stop-color)="(?:black|white)"/gi, '$1="#"')
				.replace(/fill-opacity="[^"]+"/g, "");
			const clipIds = Array.from(
				svg.matchAll(/<clipPath\b[^>]*\bid="([^"]+)"/g),
			).map((m) => m[1] ?? "");
			clipIds.forEach((cid, i) => {
				svg = svg
					.replaceAll(`id="${cid}"`, `id="clip-${i}"`)
					.replaceAll(`url(#${cid})`, `url(#clip-${i})`);
			});
			return svg;
		};
		expect(mask(light)).toBe(mask(dark));
		expect(art(light)).not.toBe(art(dark));
	});

	it.each(
		[...HARNESS_IDS, "unknown-agent"].flatMap((id) =>
			(["row", "page", "title"] as const).map((size) => [id, size] as const),
		),
	)(
		"gives %s one %s box: the size's own class and no size of its own",
		(id, size) => {
			const el = drawn(<AgentMark id={id} size={size} />) as HTMLElement;
			const sizes = (el.getAttribute("class") ?? "")
				.split(/\s+/)
				.filter((c) => /(^|:)(size|min-[wh]|max-[wh]|[wh])-/.test(c));
			expect(sizes).toEqual([
				{ row: "size-3.5", page: "size-4", title: "size-5" }[size],
			]);
			expect(
				["width", "height", "min-width", "min-height"].map((p) =>
					el.style.getPropertyValue(p),
				),
			).toEqual(["", "", "", ""]);
		},
	);

	it("fits OpenCode's tall artwork whole in the row box, at 11.2 by 14", () => {
		const el = drawn(<AgentMark id="opencode" size="row" />) as HTMLElement;
		expect(el.classList.contains("bg-contain")).toBe(true);
		expect(el.style.backgroundSize).toBe("");
		const [, , width = 0, height = 0] = boxes("opencode-light").view;
		const scale = 14 / Math.max(width, height);
		expect([width * scale, height * scale].map((n) => n.toFixed(1))).toEqual([
			"11.2",
			"14.0",
		]);
	});

	it.each([...HARNESS_IDS, "unknown-agent"])(
		"hides %s's mark from assistive tech",
		(id) => {
			expect(
				drawn(<AgentMark id={id} size="page" />)?.getAttribute("aria-hidden"),
			).toBe("true");
		},
	);

	it("draws copilot with Octicons 16 in a row and on a page, and 24 in a title", () => {
		const viewBoxOf = (size: MarkSize) => {
			const el = drawn(<AgentMark id="copilot" size={size} />);
			const svg =
				el?.tagName.toLowerCase() === "svg" ? el : el?.querySelector("svg");
			return [
				el?.getAttribute("data-brand"),
				el?.getAttribute("aria-hidden"),
				svg?.getAttribute("viewBox"),
			];
		};
		expect(viewBoxOf("row")).toEqual(["copilot", "true", "0 0 16 16"]);
		expect(viewBoxOf("page")).toEqual(["copilot", "true", "0 0 16 16"]);
		expect(viewBoxOf("title")).toEqual(["copilot", "true", "0 0 24 24"]);
	});

	it("gives an unknown agent letters from its id, not a generic glyph", () => {
		expect(
			drawn(<AgentMark id="unknown-agent" size="page" />)?.getAttribute(
				"data-letters",
			),
		).toBe("UA");
	});
});

describe("RegistryMark", () => {
	it.each([
		["claude-acp", "claude-code"],
		["codex-acp", "codex"],
		["opencode", "opencode"],
		["opencode-v2", "opencode"],
		["cursor", "cursor"],
		["grok-build", "grok"],
		["github-copilot-cli", "copilot"],
		["antigravity-acp", "antigravity"],
	])("maps ACP registry entry %s to canonical brand %s", (id, brand) => {
		const el = drawn(<RegistryMark id={id} mark="ZZ" size="page" />);
		expect([
			el?.getAttribute("data-brand"),
			el?.getAttribute("data-letters"),
		]).toEqual([brand, null]);
	});

	it("keeps existing initials when an ACP entry has no brand alias", () => {
		const el = drawn(<RegistryMark id="amp-acp" mark="AM" size="page" />);
		expect([
			el?.getAttribute("data-brand"),
			el?.getAttribute("data-letters"),
		]).toEqual([null, "AM"]);
	});
});
