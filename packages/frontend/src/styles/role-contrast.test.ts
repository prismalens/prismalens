// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import type { Mode, ThemeInputs } from "./colors";
import { contrastTable } from "./role-contrast";

const HUES = [0, 30, 60, 90, 120, 150, 180, 210, 240, 270, 300, 330] as const;
const MODES: readonly Mode[] = ["light", "dark"];

const SWEEP = MODES.flatMap((mode) =>
	HUES.flatMap((canvasHue) =>
		HUES.map((accentHue) => ({ mode, canvasHue, accentHue })),
	),
);

describe("role contrast hue sweep at max chroma (0.008 / 0.14)", () => {
	it.each(SWEEP)(
		"passes every AA pair in $mode mode for canvas hue $canvasHue and accent hue $accentHue",
		({ mode, canvasHue, accentHue }) => {
			const inputs: ThemeInputs = {
				canvas: { l: 0.5, c: 0.008, h: canvasHue },
				accent: { l: 0.5, c: 0.14, h: accentHue },
			};
			const rows = contrastTable(mode, inputs);
			expect(rows.length).toBe(33);
			expect(rows.filter((r) => !r.pass).map((r) => r.pair)).toEqual([]);
		},
	);
});

describe("danger-fg on danger-solid contrast", () => {
	it("passes at min 4.5 in both light (5.87) and dark (5.20) modes", () => {
		const lightRow = contrastTable("light").find(
			(r) => r.pair === "danger-fg on danger-solid",
		);
		const darkRow = contrastTable("dark").find(
			(r) => r.pair === "danger-fg on danger-solid",
		);
		expect(lightRow).toEqual({
			pair: "danger-fg on danger-solid",
			ratio: 5.87,
			min: 4.5,
			pass: true,
		});
		expect(darkRow).toEqual({
			pair: "danger-fg on danger-solid",
			ratio: 5.2,
			min: 4.5,
			pass: true,
		});
	});
});
