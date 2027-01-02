// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { X } from "lucide-react";
import { useRef, useState } from "react";
import { Palette } from "@/components/shell/Palette";
import { SEARCH_PANEL, type SearchProps } from "@/components/shell/SearchHost";
import {
	DialogBackdrop,
	DialogClose,
	DialogContent,
	DialogTitle,
	Dialog as SdkDialog,
} from "@/components/ui/sdk-dialog";

/** Search's window: the SDK's dialog around the palette, loaded on the first Ctrl K. */
export function SearchDialog({
	open,
	onOpenChange,
	takeTyped,
	returnTo,
	onClosed,
	tab,
}: SearchProps) {
	const [ran, setRan] = useState(false);
	/** The address when a result ran, to tell an action that stayed on the page from a move. */
	const at = useRef("");
	const panel = useRef<HTMLDivElement>(null);
	// Each opening is its own dialog: one reopened while it fades out would come back unfocused.
	const [opening, setOpening] = useState({ open, n: 0 });
	if (opening.open !== open) {
		setOpening({ open, n: opening.n + (open ? 1 : 0) });
		if (open) setRan(false);
	}
	const state = open ? "open" : "closed";
	return (
		<SdkDialog
			key={opening.n}
			open={open}
			onOpenChange={onOpenChange}
			onOpenChangeComplete={(next) => {
				// A result may take focus itself; one that neither did nor left the page gives it back.
				if (next) return;
				const now = document.activeElement;
				if (
					ran &&
					at.current === location.href &&
					(!now || now === document.body || panel.current?.contains(now))
				)
					returnTo?.()?.focus();
				onClosed?.();
			}}
		>
			<DialogBackdrop
				data-float="scrim"
				data-state={state}
				className="fixed inset-0 z-50 bg-scrim"
			/>
			<DialogContent
				data-float="dialog"
				data-state={state}
				className={SEARCH_PANEL}
				data-testid="thread-search"
				ref={panel}
				// The input focuses itself (`autoFocus`): the SDK's own first focus selects the
				// words typed while it loaded, and the next key would replace them.
				initialFocus="none"
				finalFocus={ran ? "none" : returnTo}
			>
				<DialogTitle className="sr-only">Search</DialogTitle>
				{open && (
					<Palette
						onDone={(how) => {
							setRan(how === "ran");
							at.current = location.href;
							onOpenChange(false);
						}}
						takeTyped={takeTyped}
						{...(tab ? { tab } : {})}
					/>
				)}
				<DialogClose className="absolute top-3 right-3 inline-flex size-7 items-center justify-center rounded-control text-text-3 transition-colors duration-(--dur-instant) hover:bg-surface-3 hover:text-text-1 disabled:pointer-events-none">
					<X className="size-4" />
					<span className="sr-only">Close</span>
				</DialogClose>
			</DialogContent>
		</SdkDialog>
	);
}
