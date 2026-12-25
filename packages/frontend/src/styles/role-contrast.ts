// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	blend,
	type Oklch as CuloriOklch,
	formatRgb,
	wcagContrast,
} from "culori";
import {
	deriveRoles,
	type Mode,
	type Oklch,
	RELIEF,
	type ThemeInputs,
} from "./colors.ts";

/** Translucent layers composite in gamma sRGB over what they cover, as browsers paint them. */
function paint(layers: readonly Oklch[]): string {
	const colours = layers.map(
		(o): CuloriOklch => ({
			mode: "oklch",
			l: o.l,
			c: o.c,
			h: o.h,
			alpha: o.a ?? 1,
		}),
	);
	return formatRgb(blend(colours, "normal", "rgb"));
}

export interface ContrastRow {
	pair: string;
	ratio: number;
	min: number;
	pass: boolean;
}

/**
 * WCAG 2 contrast of each text/surface pair the app paints. A "busy backdrop" is text-1 over
 * 40% of what a glass layer blurs; status text is held on surface-3, as #848 set.
 */
export function contrastTable(
	mode: Mode,
	inputs: ThemeInputs = RELIEF,
): ContrastRow[] {
	const t = deriveRoles(mode, inputs);
	const busy: Oklch = { ...t["text-1"], a: 0.4 };
	const on = (pair: string, fg: Oklch, bg: Oklch[], min = 4.5): ContrastRow => {
		const ratio = wcagContrast(paint([...bg, fg]), paint(bg));
		return {
			pair,
			ratio: Math.round(ratio * 100) / 100,
			min,
			pass: ratio >= min,
		};
	};
	return [
		on("text-1 on canvas", t["text-1"], [t.canvas]),
		on("text-2 on canvas", t["text-2"], [t.canvas]),
		on("text-3 on canvas", t["text-3"], [t.canvas]),
		on("text-3 on sidebar", t["text-3"], [t.sidebar]),
		on("text-3 on well", t["text-3"], [t.well]),
		on("text-3 on surface-1", t["text-3"], [t["surface-1"]]),
		on("text-2 on surface-2", t["text-2"], [t["surface-2"]]),
		on("text-3 on surface-3", t["text-3"], [t["surface-3"]]),
		on("text-2 on surface-4", t["text-2"], [t["surface-4"]]),
		on("text-1 on row hover", t["text-1"], [t.sidebar, t["row-hover"]]),
		on("text-1 on selected row", t["text-1"], [t.sidebar, t["row-selected"]]),
		on("accent on canvas", t.accent, [t.canvas]),
		on("accent on sidebar", t.accent, [t.sidebar]),
		on("accent-fg on accent-solid", t["accent-fg"], [t["accent-solid"]]),
		on("accent-fg on accent-hover", t["accent-fg"], [t["accent-hover"]]),
		on("danger-fg on danger-solid", t["danger-fg"], [t["danger-solid"]]),
		on("danger-fg on danger-hover", t["danger-fg"], [t["danger-hover"]]),
		on("text-1 on control", t["text-1"], [t.canvas, t.control]),
		on("text-1 on control hover", t["text-1"], [t.canvas, t["control-hover"]]),
		on("text-1 on glass over canvas", t["text-1"], [t.canvas, t.glass]),
		on("text-3 on glass over canvas", t["text-3"], [t.canvas, t.glass]),
		on("text-3 on glass over a busy backdrop", t["text-3"], [
			t.canvas,
			busy,
			t.glass,
		]),
		on("text-1 on glass over text-1", t["text-1"], [t["text-1"], t.glass]),
		on("text-1 on glass over scrim", t["text-1"], [t.canvas, t.scrim, t.glass]),
		on("focus ring on canvas", t.focus, [t.canvas], 3),
		on("control-edge on canvas", t["control-edge"], [t.canvas], 3),
		on("control-edge on surface-2", t["control-edge"], [t["surface-2"]], 3),
		on("control-edge on surface-3", t["control-edge"], [t["surface-3"]], 3),
		...(
			[
				"danger",
				"live",
				"ok",
				"warn",
				"info",
				"done",
				"neutral",
				"sev-high",
				"sev-low",
			] as const
		).map((k) => on(`${k} on surface-3`, t[k], [t["surface-3"]])),
	];
}
