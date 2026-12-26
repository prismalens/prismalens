// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import { KindIcon } from "@/components/settings/source-words";
import { BrandMark, brandMarkId } from "./brand-marks";

function render(node: React.ReactNode) {
	const host = document.createElement("div");
	act(() => createRoot(host).render(node));
	return host;
}

describe("BrandMark", () => {
	it.each(["prometheus", "gitlab", "gitlab-token", "bitbucket", "render"])(
		"draws a Simple Icons mark for %s, hidden from assistive tech",
		(id) => {
			const svg = render(<BrandMark id={id} size="page" />).querySelector(
				"svg",
			);
			expect(svg?.getAttribute("aria-hidden")).toBe("true");
			expect(svg?.querySelector("path")).not.toBeNull();
		},
	);

	it.each([
		["github", "github"],
		["github-token", "github"],
		["git", "git"],
		["git-host-token", "git"],
	])(
		"maps %s to %s and draws it with data-brand-mark and themed background files",
		(id, brand) => {
			expect(brandMarkId(id)).toBe(brand);
			const host = render(<BrandMark id={id} size="page" />);
			const el = host.querySelector("[data-brand-mark]") as HTMLElement | null;
			expect(el).not.toBeNull();
			expect(el?.getAttribute("aria-hidden")).toBe("true");
			expect(host.querySelector("svg")).toBeNull();
			expect(el?.style.getPropertyValue("--logo-light")).toMatch(/^url\(/);
			expect(el?.style.getPropertyValue("--logo-dark")).toMatch(/^url\(/);
			const canonical = render(
				<BrandMark id={brand} size="page" />,
			).querySelector("[data-brand-mark]") as HTMLElement | null;
			expect(el?.style.getPropertyValue("--logo-light")).toBe(
				canonical?.style.getPropertyValue("--logo-light"),
			);
			expect(el?.style.getPropertyValue("--logo-dark")).toBe(
				canonical?.style.getPropertyValue("--logo-dark"),
			);
			const classes = el?.className.split(/\s+/) ?? [];
			expect(classes).toContain("bg-(image:--logo-light)");
			expect(classes).toContain("dark:bg-(image:--logo-dark)");
		},
	);

	it.each(["alertmanager", "loki"])(
		"has no mark for %s, so the caller keeps its own icon",
		(id) => {
			expect(brandMarkId(id)).toBeUndefined();
			expect(
				render(<BrandMark id={id} size="page" />).querySelector("svg"),
			).toBeNull();
			expect(
				render(<BrandMark id={id} size="page" />).querySelector(
					"[data-brand-mark]",
				),
			).toBeNull();
		},
	);

	it("KindIcon shows the vendor mark when there is one and its glyph otherwise", () => {
		expect(
			render(<KindIcon kind="gitlab" size="page" />).querySelector(
				"[data-brand-mark]",
			),
		).not.toBeNull();
		expect(
			render(<KindIcon kind="unknown" size="page" />).querySelector(
				"[data-brand-mark]",
			),
		).toBeNull();
	});
});
