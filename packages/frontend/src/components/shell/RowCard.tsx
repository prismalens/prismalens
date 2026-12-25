// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import * as P from "@radix-ui/react-popover";
import type { ReactNode, RefObject } from "react";
import { FAMILY_CLASS, SURFACE } from "@/components/kit/Popover";
import { cn } from "@/lib/utils";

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
	return (
		<P.Root
			open
			onOpenChange={(open) => {
				if (!open) onClose();
			}}
		>
			<P.Anchor
				virtualRef={anchor as RefObject<{ getBoundingClientRect(): DOMRect }>}
			/>
			<P.Portal>
				<P.Content
					side={side}
					align="start"
					sideOffset={6}
					collisionPadding={8}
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
						// Not the room left on its side: capped by that, a card that grows never turns to the roomier one.
						"max-h-[70dvh] p-3",
						passive && "pointer-events-none",
					)}
					data-testid={testId}
					{...hold}
				>
					{children}
				</P.Content>
			</P.Portal>
		</P.Root>
	);
}
