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
			expect(rows.length).toBe(34);
			expect(rows.filter((r) => !r.pass).map((r) => r.pair)).toEqual([]);
		},
	);
});

const contrastRow = (mode: Mode, pair: string) =>
	contrastTable(mode).find((r) => r.pair === pair);

describe("danger-fg on danger-solid contrast", () => {
	it("passes at min 4.5 in both light (5.87) and dark (5.20) modes", () => {
		expect(contrastRow("light", "danger-fg on danger-solid")).toEqual({
			pair: "danger-fg on danger-solid",
			ratio: 5.87,
			min: 4.5,
			pass: true,
		});
		expect(contrastRow("dark", "danger-fg on danger-solid")).toEqual({
			pair: "danger-fg on danger-solid",
			ratio: 5.2,
			min: 4.5,
			pass: true,
		});
	});
});

describe("danger-fg on danger-hover contrast", () => {
	it("passes at min 4.5 in both light (7.43) and dark (6.44) modes", () => {
		expect(contrastRow("light", "danger-fg on danger-hover")).toEqual({
			pair: "danger-fg on danger-hover",
			ratio: 7.43,
			min: 4.5,
			pass: true,
		});
		expect(contrastRow("dark", "danger-fg on danger-hover")).toEqual({
			pair: "danger-fg on danger-hover",
			ratio: 6.44,
			min: 4.5,
			pass: true,
		});
	});
});
