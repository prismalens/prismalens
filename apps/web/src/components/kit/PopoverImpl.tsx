// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import * as PopoverPrimitive from "@radix-ui/react-popover";
import { type RefObject, useRef, useState } from "react";
import { Hint } from "@/components/shared/Hint";
import { useMediaQuery } from "@/hooks/use-media-query";
import { titleRowHeight } from "@/lib/desktop";
import { escapedHere, plainKey } from "@/lib/edges";
import { cn } from "@/lib/utils";
import { type Handoff, useHandoff } from "./Menu";
import { FAMILY_CLASS, type KitPopoverProps, SURFACE } from "./Popover";

// The popover's Radix half: loaded after a page's first content, or when one opens (#1101 category 12).

export function KitPopover({
	trigger,
	anchorRef,
	family,
	side = "bottom",
	align = "start",
	open,
	onOpenChange,
	label,
	hint,
	hintProps,
	children,
	contentProps,
	dismiss,
	defaultOpen,
	handoff,
}: KitPopoverProps & {
	/** Pressed before this code arrived: it opens as it mounts. */
	defaultOpen?: boolean;
	handoff?: Handoff;
}) {
	// Beside a row needs room; on a phone the card opens below its trigger.
	const roomy = useMediaQuery("(min-width: 640px)");
	const placed = side === "right" && !roomy ? "bottom" : side;
	const triggerRef = useRef<HTMLButtonElement>(null);
	const tabbedOut = useRef(false);
	// A caller that cancelled Escape keeps the popup open, whichever layer Radix gave the key.
	const escapeKept = useRef(false);
	const escapeAsked = useRef<Event | null>(null);
	/** True when the caller cancels this Escape; Radix or a toast may have prevented it already. */
	const callerKeeps = (e: KeyboardEvent) => {
		let kept = false;
		const prevent = e.preventDefault;
		e.preventDefault = () => {
			kept = true;
			prevent.call(e);
		};
		contentProps?.onEscapeKeyDown?.(e);
		e.preventDefault = prevent;
		return kept;
	};
	const contentRef = useRef<HTMLDivElement>(null);
	useHandoff(handoff, triggerRef);
	const [own, setOwn] = useState(!!defaultOpen);
	const shown = open ?? own;
	const change = (next: boolean) => {
		setOwn(next);
		onOpenChange?.(next);
	};
	// A reopen inside the close animation would reuse the closing content, which never takes
	// focus again: each open mounts its own, and a late close from the last one moves nothing.
	const [opens, setOpens] = useState(0);
	const [was, setWas] = useState(shown);
	if (shown !== was) {
		setWas(shown);
		if (shown) setOpens(opens + 1);
	}
	const live = useRef(shown);
	live.current = shown;
	const t = (
		<PopoverPrimitive.Trigger ref={triggerRef} asChild>
			{trigger}
		</PopoverPrimitive.Trigger>
	);
	return (
		<PopoverPrimitive.Root open={shown} onOpenChange={change}>
			{anchorRef ? (
				<PopoverPrimitive.Anchor
					virtualRef={anchorRef as RefObject<HTMLElement>}
				/>
			) : hint ? (
				<Hint label={hint} {...hintProps}>
					{t}
				</Hint>
			) : (
				t
			)}
			<PopoverPrimitive.Portal>
				<PopoverPrimitive.Content
					key={opens}
					ref={contentRef}
					side={placed}
					align={align}
					sideOffset={6}
					collisionPadding={{
						top: titleRowHeight(),
						bottom: 8,
						left: 8,
						right: 8,
					}}
					aria-label={label}
					data-float="pop"
					data-escape="own"
					data-family={family}
					className={cn(SURFACE, FAMILY_CLASS[family], "p-1")}
					{...contentProps}
					onInteractOutside={(e) => {
						// A press on the anchor's own buttons is theirs to answer.
						if (anchorRef?.current?.contains(e.target as Node))
							e.preventDefault();
						contentProps?.onInteractOutside?.(e);
					}}
					onEscapeKeyDown={(e) => {
						// Escape inside an input method ends the composition; it never closes the popup.
						escapeAsked.current = e;
						escapeKept.current = false;
						if (e.isComposing || e.keyCode === 229) return e.preventDefault();
						escapeKept.current = callerKeeps(e);
						// Focus inside: the content closes on this key after its caller's onKeyDown,
						// which may still cancel it. Focus elsewhere (the trigger): Radix dismisses.
						const at = e.target instanceof Node ? e.target : null;
						if (at && contentRef.current?.contains(at)) e.preventDefault();
					}}
					onCloseAutoFocus={(e) => {
						if (live.current) {
							tabbedOut.current = false;
							e.preventDefault();
							return;
						}
						if (tabbedOut.current) {
							tabbedOut.current = false;
							e.preventDefault();
						}
						contentProps?.onCloseAutoFocus?.(e);
					}}
					onKeyDown={(e) => {
						// Radix may have prevented this key already: a cancel is the caller's own call.
						let cancelled = false;
						const prevent = e.preventDefault;
						e.preventDefault = () => {
							cancelled = true;
							prevent.call(e);
						};
						contentProps?.onKeyDown?.(e);
						e.preventDefault = prevent;
						if (escapedHere(e)) {
							// A newer layer (a toast) took the key from Radix: the caller is asked here.
							const asked = escapeAsked.current === e.nativeEvent;
							const kept =
								(asked ? escapeKept.current : callerKeeps(e.nativeEvent)) ||
								cancelled;
							escapeKept.current = false;
							escapeAsked.current = null;
							if (!kept) change(false);
							return;
						}
						// Edge popup → after-trigger: the browser tabs on natively from the trigger.
						if (dismiss !== "tab-out" || e.key !== "Tab") return;
						if (e.defaultPrevented || !plainKey(e, true)) return;
						tabbedOut.current = true;
						triggerRef.current?.focus({ preventScroll: true });
						change(false);
					}}
				>
					{children}
				</PopoverPrimitive.Content>
			</PopoverPrimitive.Portal>
		</PopoverPrimitive.Root>
	);
}
