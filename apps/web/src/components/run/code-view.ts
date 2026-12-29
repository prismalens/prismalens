// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import DiffsWorker from "@pierre/diffs/worker/worker.js?worker";
import type { CSSProperties } from "react";
import { DIFF_THEMES } from "@/components/thread/diff/diff-themes";

/** What every `@pierre/diffs` view of code shares: its workers, theme and type. */
export const POOL = {
	poolOptions: { workerFactory: () => new DiffsWorker(), poolSize: 2 },
	// WebAssembly is blocked by the app's CSP (no 'wasm-unsafe-eval'), so the JS regex engine.
	// A pooled view draws with the pool's theme, not its own `theme` option (#1238).
	highlighterOptions: {
		preferredHighlighter: "shiki-js" as const,
		theme: DIFF_THEMES,
	},
};

export const CODE_STYLE = {
	"--diffs-font-family": "var(--font-mono)",
	"--diffs-font-size": "12px",
	"--diffs-line-height": "18px",
	"--diffs-light-bg": "var(--surface-1)",
	"--diffs-dark-bg": "var(--surface-1)",
	"--diffs-bg-selection-override": "oklch(from var(--accent) l c h / 0.16)",
} as CSSProperties;
