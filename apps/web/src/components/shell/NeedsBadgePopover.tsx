// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useLocation } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { FAMILY_CLASS, SURFACE } from "@/components/kit/Popover";
import {
	BADGE_CLASS,
	BadgeFace,
	type BadgeFaceProps,
	type BadgeProps,
	takeEarlyClick,
} from "@/components/shell/NeedsBadge";
import { NeedsPopoverList } from "@/components/shell/NeedsList";
import {
	Popover,
	PopoverPortal,
	PopoverRawContent,
	PopoverTrigger,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";

/** How long a pointer may cross from the badge to its list, or leave it, before it closes. */
const HOVER_MS = 150;

/**
 * The badge with its list: hover or focus previews the threads that need you by kind,
 * and a click or tap keeps them open, each with its one fix.
 */
export function NeedsBadgePopover({
	className,
	testId,
	side = "bottom",
	count,
	asks,
	says,
}: BadgeProps & BadgeFaceProps) {
	const [open, setOpen] = useState(false);
	const pinned = useRef(false);
	// Focus the closing list hands back to the badge must not open it again.
	const returning = useRef(false);
	const at = useLocation({ select: (l) => l.pathname });
	// A thread opened from the list is what the person wants to see now, not the list over it.
	const shownAt = useRef(at);
	useEffect(() => {
		if (shownAt.current === at) return;
		shownAt.current = at;
		pinned.current = false;
		setOpen(false);
	}, [at]);
	const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
	useEffect(() => () => clearTimeout(timer.current), []);
	// A click on the badge before this code arrived opens the list now, kept open.
	useEffect(() => {
		if (!takeEarlyClick(testId)) return;
		pinned.current = true;
		setOpen(true);
	}, [testId]);
	const later = (next: boolean) => {
		clearTimeout(timer.current);
		timer.current = setTimeout(() => setOpen(next), HOVER_MS);
	};
	const hoverIn = (e: React.PointerEvent) => {
		if (e.pointerType !== "touch") later(true);
	};
	const hoverOut = (e: React.PointerEvent) => {
		if (e.pointerType !== "touch" && !pinned.current) later(false);
	};
	return (
		<Popover
			open={open}
			onOpenChange={(next) => {
				clearTimeout(timer.current);
				if (!next) pinned.current = false;
				setOpen(next);
			}}
		>
			<PopoverTrigger asChild>
				<button
					type="button"
					aria-label={says}
					onPointerEnter={hoverIn}
					onPointerLeave={hoverOut}
					onFocus={(e) => {
						if (returning.current) returning.current = false;
						else if (e.target.matches(":focus-visible")) later(true);
					}}
					onClick={(e) => {
						// A click keeps the list open; Radix's own toggle runs after this.
						if (open && !pinned.current) {
							e.preventDefault();
							pinned.current = true;
						} else pinned.current = !open;
					}}
					className={cn(BADGE_CLASS, className)}
					data-testid={testId}
					data-asks={asks || undefined}
					data-needs-badge
				>
					<BadgeFace count={count} asks={asks} />
				</button>
			</PopoverTrigger>
			<PopoverPortal>
				<PopoverRawContent
					side={side}
					align="start"
					sideOffset={6}
					collisionPadding={8}
					aria-label="Needs you"
					onPointerEnter={() => clearTimeout(timer.current)}
					onPointerLeave={hoverOut}
					onOpenAutoFocus={(e) => {
						if (!pinned.current) return e.preventDefault();
						// Radix skips links, so it would land on the first button, a fix far down the list.
						const first =
							e.currentTarget instanceof Element
								? e.currentTarget.querySelector<HTMLElement>("a[href]")
								: null;
						if (!first) return;
						e.preventDefault();
						first.focus({ preventScroll: true });
					}}
					onCloseAutoFocus={() => {
						returning.current = true;
						setTimeout(() => {
							returning.current = false;
						});
					}}
					data-float="pop"
					className={cn(
						SURFACE,
						FAMILY_CLASS.card,
						"flex max-h-[min(70vh,560px)] w-[min(400px,calc(100vw-16px))] flex-col overflow-y-auto p-2",
					)}
					data-testid="needs-popover"
				>
					<NeedsPopoverList />
				</PopoverRawContent>
			</PopoverPortal>
		</Popover>
	);
}
