// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { X } from "lucide-react";
import { useEffect, useState } from "react";
import { Ring } from "@/components/shared/Ring";
import { BottomPanel } from "@/components/shell/PanelShell";
import { Button } from "@/components/ui/button";
import { useLayoutPrefs } from "@/hooks/use-layout-prefs";
import { PHONE, useMediaQuery } from "@/hooks/use-media-query";
import { useAppCommand } from "@/lib/app-commands";
import { lazyPart } from "@/lib/lazy";
import { terminalStore } from "@/lib/terminal/store";

/** The terminal's code loads on its first open, not with every page (#1101 category 12). */
export const TerminalPanel = lazyPart(
	() => import("./TerminalPanel").then((m) => m.TerminalPanel),
	(p: { onHide?: () => void }) => <TerminalLoading onHide={p.onHide} />,
	{
		now: true,
		// The dock stays mounted when hidden, so a load that failed offers its own retry (#1334 L3).
		failed: (retry, p) => <TerminalLoading onHide={p.onHide} retry={retry} />,
	},
);

/** The panel's place while its code loads on a slow link: a word and the close, never a blank strip. */
function TerminalLoading({
	onHide,
	retry,
}: {
	onHide?: () => void;
	/** Set once the code could not load. */
	retry?: () => void;
}) {
	return (
		<section
			aria-label="Terminal"
			className="flex h-full min-h-0 flex-col bg-surface-1"
			data-testid="terminal-loading"
		>
			<div className="flex h-9 flex-none items-center justify-end pr-1.5">
				<Button
					type="button"
					variant="text"
					size="icon-sm"
					aria-label="Hide the terminal"
					onClick={onHide}
				>
					<X aria-hidden />
				</Button>
			</div>
			<p
				role="status"
				className="m-0 flex flex-1 items-center justify-center gap-2 text-body text-text-2"
			>
				{retry ? (
					"The terminal could not load."
				) : (
					<>
						<Ring className="size-3.5" />
						Opening the terminal
					</>
				)}
			</p>
			{retry && (
				<div className="flex flex-none justify-center pb-4">
					<Button type="button" variant="outline" size="sm" onClick={retry}>
						Try again
					</Button>
				</div>
			)}
		</section>
	);
}

/**
 * The terminal in the layout's bottom panel (#931). Mounted once by the
 * authenticated layout; Ctrl+`, the sidebar's Terminal door and Run in
 * terminal open it. Hidden, it stays mounted, so its shells keep running.
 */
export function TerminalDock({
	managing,
}: {
	/** The managing page open now: it shows the terminal only for a button pressed on that page. */
	managing?: string;
}) {
	const { bottomPanel, setBottomPanel } = useLayoutPrefs();
	const [asked, setAsked] = useState<{ page: string; by: Element | null }>();
	if (asked && asked.page !== managing) setAsked(undefined);
	const shown = managing ? asked?.page === managing : bottomPanel;
	const [opened, setOpened] = useState(shown);
	if (shown && !opened) setOpened(true);
	// The dock is the host before its panel's code loads, so Run in terminal shows from the start.
	useEffect(() => terminalStore.registerHost(), []);
	// A phone has no bottom panel: the command would open nothing there (#1154).
	const phone = useMediaQuery(PHONE);
	useAppCommand(
		"terminal",
		() => setBottomPanel(!bottomPanel),
		!phone && !managing,
	);

	useEffect(() => {
		const off = terminalStore.onOpenRequest(() => {
			if (managing) setAsked({ page: managing, by: document.activeElement });
			else setBottomPanel(true);
		});
		return () => {
			off();
		};
	}, [managing, setBottomPanel]);

	const hide = () => {
		if (!managing) return setBottomPanel(false);
		setAsked(undefined);
		// A button in a dialog that closed is gone; the page's heading takes the focus then.
		const to = asked?.by?.isConnected
			? asked.by
			: document.querySelector("main h1");
		(to as HTMLElement | null)?.focus();
	};

	return (
		<BottomPanel label="Terminal" open={shown}>
			{opened && <TerminalPanel open={shown} onHide={hide} />}
		</BottomPanel>
	);
}
