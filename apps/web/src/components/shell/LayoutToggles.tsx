// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

"use no memo"; // Compiled, key hints that load after first paint never show.

import { PanelBottom, PanelRight } from "lucide-react";
import {
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { HeaderToggle } from "@/components/thread/HeaderToggle";
import { useLayoutPrefs } from "@/hooks/use-layout-prefs";
import { PHONE, useMediaQuery } from "@/hooks/use-media-query";
import { runAppCommand, useAppCommand } from "@/lib/app-commands";
import { desktopBridge } from "@/lib/desktop";
import { useRightPanelWidth } from "./PanelShell";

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
	const was = useRef(open);
	useEffect(() => {
		const moved = was.current !== open;
		was.current = open;
		if (!moved) return;
		// The pressed toggle unmounts as the pair moves between header and panel; focus follows it.
		const frame = requestAnimationFrame(() => {
			const at = document.activeElement;
			if (at && at !== document.body && at.isConnected) return;
			document
				.querySelector<HTMLElement>('[data-testid="panel-toggle"]')
				?.focus();
		});
		return () => cancelAnimationFrame(frame);
	}, [open]);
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

/** An action's keys, read after first paint: the shortcut registry stays out of every page's shell. */
function useKeys(action: string): string[] | undefined {
	const [keys, setKeys] = useState<string[]>();
	useEffect(() => {
		let live = true;
		let off = () => {};
		void Promise.all([
			import("@/lib/actions/menu-entries"),
			import("@/lib/shortcuts"),
		]).then(
			([m, s]) => {
				if (!live) return;
				const read = () => setKeys(m.keyText(s.bindingOf(action)).split("+"));
				read();
				off = s.onRemaps(read);
			},
			() => {},
		);
		return () => {
			live = false;
			off();
		};
	}, [action]);
	return keys;
}

/**
 * The terminal and right panel toggles at the window's top right on every page: the header's
 * end, or the panel's tab row while the panel is open, so they never move under the pointer.
 * A page with no right panel shows its toggle inert, with a hint saying so.
 */
export function LayoutToggles({
	place = "header",
}: {
	place?: "header" | "panel";
}) {
	const phone = useMediaQuery(PHONE);
	const { bottomPanel } = useLayoutPrefs();
	const right = useSyncExternalStore(
		subscribe,
		() => current,
		() => null,
	);
	// The pair moves between header and panel as the panel docks or floats: the focused one's twin
	// takes focus a frame later.
	const focused = useRef<HTMLElement | null>(null);
	useLayoutEffect(() => () => {
		const was = focused.current;
		if (!was) return;
		requestAnimationFrame(() => {
			if (was.isConnected || focused.current !== was) return;
			focused.current = null;
			const at = document.activeElement;
			if (at && at !== document.body && at.isConnected) return;
			document
				.querySelector<HTMLElement>(`[data-testid="${was.dataset.testid}"]`)
				?.focus();
		});
	});
	const terminalKeys = useKeys("app.terminal");
	const panelKeys = useKeys("app.rightPanel");
	const width = useRightPanelWidth();
	// The open panel covers the header's end, except floating in the desktop app, which starts below it.
	const covered = !!right?.open && !(width.floating && !!desktopBridge());
	// A phone has no bottom panel; its right panel is a sheet, toggled here only where the page asks.
	if (phone && (place === "panel" || !right?.phone)) return null;
	if (!phone && (place === "header" ? covered : !covered)) return null;
	return (
		<div
			className="flex shrink-0 items-center gap-1"
			data-testid="layout-toggles"
			onFocus={(e) => {
				focused.current = e.target;
			}}
			onBlur={(e) => {
				const from = e.target;
				// A button removed while focused still blurs; only one still on the page lets go.
				queueMicrotask(() => {
					if (from.isConnected) focused.current = null;
				});
			}}
		>
			{!phone && (
				<HeaderToggle
					label={bottomPanel ? "Hide the terminal" : "Show the terminal"}
					keys={terminalKeys}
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
				keys={right ? panelKeys : undefined}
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
