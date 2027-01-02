// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	DialogBackdrop as SdkBackdrop,
	DialogClose as SdkClose,
	DialogContent as SdkContent,
	DialogDescription as SdkDescription,
	Dialog as SdkDialog,
	DialogTitle as SdkTitle,
	DialogTrigger as SdkTrigger,
} from "@ui-sdk/react/dialog";
import { X } from "lucide-react";
import type * as React from "react";
import { useHeightLock } from "@/hooks/use-height-lock";
import { cn } from "@/lib/utils";
import { floatState, type Openable, type Rendered } from "./part";

/** Fixed widths: a dialog never resizes to its content's width. `xl` is the larger preview's only. */
const WIDTH = {
	sm: "w-[min(400px,calc(100%-2rem))]",
	md: "w-[min(480px,calc(100%-2rem))]",
	lg: "w-[min(640px,calc(100%-2rem))]",
	xl: "w-[min(1040px,calc(100%-64px))]",
} as const;

interface DialogProps extends Openable {
	/** Runs once the dialog has finished opening or closing, after its motion. */
	onOpenChangeComplete?: (open: boolean) => void;
	/** `false` holds the dialog open against Escape and the scrim; a Close part still closes it. */
	dismissible?: boolean;
	/** Runs each time `dismissible={false}` refused Escape or a press on the scrim. */
	onDismissAttempt?: () => void;
}

/**
 * A modal dialog: the page behind is inert and does not scroll, Tab stays inside, and Escape, the
 * scrim and a Close part dismiss it.
 */
function Dialog({ onOpenChange, onDismissAttempt, ...props }: DialogProps) {
	return (
		<SdkDialog
			{...props}
			onOpenChange={(open) => onOpenChange?.(open)}
			onDismissAttempt={() => onDismissAttempt?.()}
		/>
	);
}

/** The button that opens the dialog. */
function DialogTrigger(props: React.ComponentProps<"button"> & Rendered) {
	return <SdkTrigger {...props} />;
}

interface ContentProps extends React.ComponentProps<"div"> {
	size?: keyof typeof WIDTH;
	/** Follow the content's height as it changes; other dialogs never shrink while open. */
	fit?: boolean;
	/** Where focus opens, in place of the first control inside. */
	initialFocus?: React.RefObject<HTMLElement | null>;
	/** Where focus returns on closing, in place of the opener. */
	finalFocus?: React.RefObject<HTMLElement | null>;
}

/**
 * The dialog's box, with its scrim and corner Close. Focus opens on the first control inside and
 * returns to the opener. `className` is layout only; `data-testid`, `aria-*` and key handlers
 * land on the element with the dialog role.
 */
function DialogContent({
	size = "md",
	fit = false,
	initialFocus,
	finalFocus,
	className,
	children,
	ref,
	...props
}: ContentProps) {
	const lock = useHeightLock<HTMLDivElement>(ref ?? null);
	return (
		<>
			<SdkBackdrop
				className="fixed inset-0 size-full bg-scrim"
				render={(given, s) => (
					<div {...given} data-float="scrim" data-state={floatState(s.open)} />
				)}
			/>
			<SdkContent
				{...props}
				ref={fit ? ref : lock}
				initialFocus={initialFocus && (() => initialFocus.current)}
				finalFocus={finalFocus && (() => finalFocus.current)}
				className={cn(
					"floating fixed inset-0 m-auto flex h-fit max-h-[80dvh] flex-col gap-4 overflow-hidden rounded-dialog p-5 text-text-1 outline-none",
					WIDTH[size],
					className,
				)}
				render={(given, s) => (
					<div
						{...given}
						data-float="dialog"
						data-behaviour="ui-dialog"
						data-state={floatState(s.open)}
					/>
				)}
			>
				{children}
				<SdkClose
					aria-label="Close"
					className="absolute top-3 right-3 inline-flex size-7 items-center justify-center rounded-control text-text-3 transition-colors duration-(--dur-instant) hover:bg-surface-3 hover:text-text-1 disabled:pointer-events-none"
				>
					<X aria-hidden className="size-4" />
				</SdkClose>
			</SdkContent>
		</>
	);
}

/** The title and description, clear of the corner Close. */
function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
	return (
		<div
			className={cn("flex flex-col gap-1 pr-8 text-left", className)}
			{...props}
		/>
	);
}

/** Names the dialog. */
function DialogTitle({ className, ...props }: React.ComponentProps<"h2">) {
	return <SdkTitle {...props} className={cn("text-title", className)} />;
}

/** Describes the dialog. */
function DialogDescription({ className, ...props }: React.ComponentProps<"p">) {
	return (
		<SdkDescription
			{...props}
			className={cn("text-body text-text-2", className)}
		/>
	);
}

/**
 * The one region of a dialog that scrolls: the box never does, so the title and the buttons stay
 * put. Its padding keeps a field's focus ring from being cut off.
 */
function DialogBody({ className, ...props }: React.ComponentProps<"div">) {
	return (
		<div
			className={cn(
				"-m-1 grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] content-start gap-3 overflow-x-hidden overflow-y-auto p-1",
				className,
			)}
			{...props}
		/>
	);
}

/** The dialog's buttons: Cancel, then the verb. */
function DialogFooter({ className, ...props }: React.ComponentProps<"div">) {
	return (
		<div
			className={cn("flex flex-wrap justify-end gap-2 pt-1", className)}
			{...props}
		/>
	);
}

/** A button that closes the dialog. */
function DialogClose(
	props: Omit<React.ComponentProps<"button">, "value"> & Rendered,
) {
	return <SdkClose {...props} />;
}

export {
	Dialog,
	DialogBody,
	DialogClose,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
};
