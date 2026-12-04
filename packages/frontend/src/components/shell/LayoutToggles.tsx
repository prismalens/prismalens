// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { PanelBottom, PanelRight } from "lucide-react";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { keyText } from "@/components/kit/menu-entries";
import { HeaderToggle } from "@/components/thread/HeaderToggle";
import { useLayoutPrefs } from "@/hooks/use-layout-prefs";
import { PHONE, useMediaQuery } from "@/hooks/use-media-query";
import { runAppCommand, useAppCommand } from "@/lib/app-commands";
import { bindingOf } from "@/lib/shortcuts";

/** The page's right panel, as the header's toggle drives it. */
export interface RightPanelControl {
	open: boolean;
	toggle: () => void;
	/** The page is still loading what the panel shows. */
	disabled?: boolean;
	/** The panel's element id, for `aria-controls`. */
	controls: string;
	/** The toggle stays on a phone, where the panel is a sheet only it opens. */
	phone?: boolean;
}

let current: RightPanelControl | null = null;
const listeners = new Set<() => void>();
const publish = (next: RightPanelControl | null) => {
	current = next;
	for (const l of listeners) l();
};
const subscribe = (l: () => void) => {
	listeners.add(l);
	return () => listeners.delete(l);
};

/** A page offers its right panel to the header's toggle and `app.rightPanel` while it is mounted. */
export function useRightPanelControl(control: RightPanelControl | null) {
	const latest = useRef(control);
	latest.current = control;
	const has = !!control;
	const open = !!control?.open;
	const disabled = !!control?.disabled;
	const controls = control?.controls ?? "";
	const phone = !!control?.phone;
	useEffect(() => {
		if (!has) return;
		const mine: RightPanelControl = {
			open,
			disabled,
			controls,
			phone,
			toggle: () => latest.current?.toggle(),
		};
		publish(mine);
		return () => {
			if (current === mine) publish(null);
		};
	}, [has, open, disabled, controls, phone]);
	useAppCommand("rightPanel", () => latest.current?.toggle(), has && !disabled);
}

const keysOf = (action: string) => keyText(bindingOf(action)).split("+");

/**
 * The terminal and right panel toggles at every page header's end, in one fixed place.
 * A page with no right panel shows its toggle inert, with a hint saying so.
 */
export function LayoutToggles() {
	const phone = useMediaQuery(PHONE);
	const { bottomPanel } = useLayoutPrefs();
	const right = useSyncExternalStore(
		subscribe,
		() => current,
		() => null,
	);
	// A phone has no bottom panel; its right panel is a sheet, toggled here only where the page asks.
	if (phone && !right?.phone) return null;
	return (
		<div
			className="flex shrink-0 items-center gap-1"
			data-testid="layout-toggles"
		>
			{!phone && (
				<HeaderToggle
					label={bottomPanel ? "Hide the terminal" : "Show the terminal"}
					keys={keysOf("app.terminal")}
					pressed={bottomPanel}
					onToggle={() => runAppCommand("terminal")}
					icon={<PanelBottom className="size-4" aria-hidden />}
					testId="terminal-toggle"
					controls="bottom"
				/>
			)}
			<HeaderToggle
				label={
					!right
						? "No panel on this page"
						: right.open
							? "Close the panel"
							: "Open the panel"
				}
				keys={right ? keysOf("app.rightPanel") : undefined}
				pressed={!!right?.open}
				disabled={!right || !!right.disabled}
				onToggle={() => right?.toggle()}
				icon={<PanelRight className="size-4" aria-hidden />}
				testId="panel-toggle"
				controls={right?.controls}
			/>
		</div>
	);
}
