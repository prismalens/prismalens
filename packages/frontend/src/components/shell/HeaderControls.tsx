// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { SquareTerminal } from "lucide-react";
import type { ReactNode } from "react";
import { HeaderToggle } from "@/components/thread/HeaderToggle";
import { useLayoutPrefs } from "@/hooks/use-layout-prefs";
import { PHONE, useMediaQuery } from "@/hooks/use-media-query";

/**
 * The workspace controls at the right of every page's title row (audit §4): Terminal,
 * then the page's own panel toggle where it has a panel. The first frame draws them, so
 * they stay out of the registry's chunk; HeaderControls.test.tsx holds them to `app.terminal`.
 */
export function HeaderControls({ panel }: { panel?: ReactNode }) {
	const phone = useMediaQuery(PHONE);
	// A phone has no bottom panel, so only the page's own panel toggle stays.
	if (phone) return panel ?? null;
	return (
		<div
			className="flex shrink-0 items-center gap-1"
			data-testid="header-controls"
		>
			<TerminalToggle />
			{panel}
		</div>
	);
}

/** Opens the terminal and puts the cursor in it; again hides it. Ctrl+` and the palette do the same. */
export function TerminalToggle() {
	const { bottomPanel, setBottomPanel } = useLayoutPrefs();
	return (
		<HeaderToggle
			label="Show or hide the terminal"
			keys={["Ctrl", "`"]}
			pressed={bottomPanel}
			disabled={false}
			onToggle={() => setBottomPanel(!bottomPanel)}
			icon={<SquareTerminal className="size-4" aria-hidden />}
			testId="header-terminal"
			controls="panel-bottom"
		/>
	);
}
