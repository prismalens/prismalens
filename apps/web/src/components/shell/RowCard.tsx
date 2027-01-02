// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ReactNode, RefObject } from "react";
import { FAMILY_CLASS, SURFACE } from "@/components/kit/Popover";
import {
	Popover,
	PopoverAnchor,
	PopoverPortal,
	PopoverRawContent,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";

/** Between the row and its card, and between the card and the screen's edge. */
const GAP = 6;
const EDGE = 8;

/**
 * A sidebar row's peek or ask card, beside the row: placed at the row through a virtual
 * anchor, so the row draws without this code (#1101 category 12).
 */
export function RowCard({
	anchor,
	side,
	label,
	testId,
	onClose,
	passive = false,
	pinned,
	hold,
	children,
}: {
	anchor: RefObject<HTMLElement | null>;
	side: "left" | "right" | "bottom";
	label: string;
	testId: string;
	onClose: () => void;
	/** Opened by a resting pointer: it takes no pointer, so leaving the row closes it. */
	passive?: boolean;
	/** Opened by a key or a press; otherwise the pointer alone holds it, wherever focus lands. */
	pinned: boolean;
	/** Keeps a card a resting pointer opened while the pointer is on it. */
	hold?:
		| {
				onPointerEnter: () => void;
				onPointerLeave: () => void;
				onPointerDownCapture: () => void;
		  }
		| undefined;
	children: ReactNode;
}) {
	const row = side === "bottom" && anchor.current?.getBoundingClientRect();
	return (
		<Popover
			open
			onOpenChange={(open) => {
				if (!open) onClose();
			}}
		>
			<PopoverAnchor
				virtualRef={anchor as RefObject<{ getBoundingClientRect(): DOMRect }>}
			/>
			<PopoverPortal>
				<PopoverRawContent
					side={side}
					align="start"
					sideOffset={GAP}
					collisionPadding={EDGE}
					onOpenAutoFocus={(e) => e.preventDefault()}
					onCloseAutoFocus={(e) => e.preventDefault()}
					// Its own row taking focus, as when React moves that row, is not leaving the card.
					onFocusOutside={(e) => {
						if (!pinned || anchor.current?.contains(e.target as Node))
							e.preventDefault();
					}}
					aria-label={label}
					data-float="pop"
					className={cn(
						SURFACE,
						FAMILY_CLASS.card,
						// It opens over the page's own text, which reads through the shared glass.
						"[--glass:var(--surface-2)]",
						"max-h-[70dvh] max-w-[calc(100vw-16px)] p-3",
						passive && "pointer-events-none",
					)}
					// The roomier side of the row, not the side it is on: capped by that one, a card that grows never turns.
					style={
						row
							? {
									maxHeight: `min(70dvh, max(${Math.floor(row.top)}px, 100dvh - ${Math.ceil(row.bottom)}px) - ${GAP + EDGE}px)`,
								}
							: undefined
					}
					data-testid={testId}
					{...hold}
				>
					{children}
				</PopoverRawContent>
			</PopoverPortal>
		</Popover>
	);
}
