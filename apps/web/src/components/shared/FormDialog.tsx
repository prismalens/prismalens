// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { type FormEvent, type ReactNode, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
	type DIALOG_WIDTH,
	Dialog,
	DialogBody,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { focusHome, returnFocus } from "@/lib/return-focus";
import { cn } from "@/lib/utils";
import { Confirm } from "./Confirm";
import { MutationError } from "./MutationError";
import { RingTick, useRingTick } from "./RingTick";

/** Controls that change a value without typing; `data-no-edit` marks a pick that only moves on. */
const PICKED =
	":is([role=checkbox], [role=radio], [role=switch], [role=option], [aria-pressed]):not([data-no-edit])";
const FIELD =
	"input:not([type=hidden], [aria-hidden]), textarea, select, [role=combobox]";

/** Fields read after the dialog opened take focus as they arrive, unless the person moved it. */
function focusLateField(form: HTMLElement) {
	let first: Element | null = null;
	// The dialog focuses its first button right after this returns.
	queueMicrotask(() => {
		first = document.activeElement;
	});
	const watch = new MutationObserver(() => {
		const field = form.querySelector<HTMLElement>(FIELD);
		if (!field) return;
		watch.disconnect();
		if (document.activeElement === first) field.focus({ preventScroll: true });
	});
	watch.observe(form, { childList: true, subtree: true });
}

/** A footer action; `false` from it keeps the dialog open (a wizard step, a field to fix). */
export type FormAction = () => unknown;

export interface FormDialogProps {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	/** What is being filled in: "Add script", "Rename thread". */
	title: ReactNode;
	description?: ReactNode;
	/** Under the title, outside the scrolling body: a wizard's steps. */
	above?: ReactNode;
	/** The main button, a submit: the verb, never OK or Yes. */
	submitLabel: string;
	/**
	 * Runs on the main button, Enter in a field and Mod+Enter. A promise holds the dialog open
	 * and uncloseable until it settles; a rejection shows inside and the same button retries.
	 * Resolving `false` keeps it open; anything else closes it.
	 */
	onSubmit: FormAction;
	/** Holds the main button while the form is not ready. */
	submitDisabled?: boolean;
	/**
	 * Something not saved: Escape, outside, Cancel and Close ask "Discard changes?". Unset, it is
	 * whether anything was typed since the dialog opened.
	 */
	dirty?: boolean;
	/** A failure from outside the dialog's own actions, shown inside. */
	error?: Error | string | null;
	/** Another real action between Cancel and the main button (Back, Save anyway); it settles the same way. */
	second?: {
		label: string;
		onClick: FormAction;
		disabled?: boolean;
		testId?: string;
	};
	/** A wizard's previous step, at the footer's start; it never closes the dialog. */
	back?: () => void;
	/** A short line at the footer's start: why the main button is held. */
	note?: ReactNode;
	size?: keyof typeof DIALOG_WIDTH;
	/** A long form: the whole screen on a phone; elsewhere its top stays put, so it only grows downwards. */
	long?: boolean;
	/** Prevent it to leave focus where the dialog's own action put it (a line staged in a terminal). */
	onCloseAutoFocus?: (event: Event) => void;
	/** On the dialog; its buttons add `-cancel`, `-second` and `-submit`. */
	testId?: string;
	/** The main button's own test id, in place of `${testId}-submit`. */
	submitTestId?: string;
	children?: ReactNode;
}

/** The one form dialog: GUIDELINES.md "Dialogs" holds when to use it and its rules. */
export function FormDialog({
	open,
	onOpenChange,
	title,
	description,
	above,
	submitLabel,
	onSubmit,
	submitDisabled = false,
	dirty,
	error,
	second,
	back,
	note,
	size,
	long = false,
	onCloseAutoFocus,
	testId,
	submitTestId,
	children,
}: FormDialogProps) {
	const [working, setWorking] = useState(false);
	const [pressed, setPressed] = useState<"main" | "second">("main");
	const [failure, setFailure] = useState<Error | null>(null);
	const [asking, setAsking] = useState(false);
	const [typed, setTyped] = useState(false);
	// Read while rendering: a menu item that opened this is gone by the first effect.
	const [home, setHome] = useState(() => (open ? focusHome() : []));
	const [seen, setSeen] = useState(open);
	if (open !== seen) {
		setSeen(open);
		setFailure(null);
		setAsking(false);
		setTyped(false);
		if (open) setHome(focusHome());
	}
	const running = useRef(false);
	const form = useRef<HTMLFormElement>(null);
	const shownError =
		failure ?? (typeof error === "string" ? new Error(error) : error);
	const ring = useRingTick(working, !!failure);

	const leave = () => {
		if (running.current) return;
		if (dirty ?? typed) setAsking(true);
		else onOpenChange(false);
	};
	const run = async (which: "main" | "second", action: FormAction) => {
		if (running.current) return;
		setFailure(null);
		let out: unknown;
		try {
			out = action();
		} catch (e) {
			setFailure(e instanceof Error ? e : new Error(String(e)));
			return;
		}
		// A plain answer settles now; only a promise shows the working state.
		if (!(out instanceof Promise)) {
			if (out !== false) onOpenChange(false);
			return;
		}
		running.current = true;
		setPressed(which);
		setWorking(true);
		try {
			const kept = (await out) === false;
			running.current = false;
			if (!kept) onOpenChange(false);
		} catch (e) {
			setFailure(e instanceof Error ? e : new Error(String(e)));
		} finally {
			running.current = false;
			setWorking(false);
		}
	};
	const submit = (e: FormEvent) => {
		// A dialog opened from inside (a folder picker) is portaled, but its submit bubbles here.
		if (e.target !== e.currentTarget) return;
		e.preventDefault();
		if (!submitDisabled) void run("main", onSubmit);
	};
	// Not `disabled` while working: that drops focus, and the same button must be ready to retry.
	const busy = { "aria-disabled": working || undefined };
	const mark = (which: "main" | "second") =>
		ring && pressed === which && <RingTick state={ring} />;

	return (
		<Dialog open={open} onOpenChange={(next) => !next && leave()}>
			<DialogContent
				size={size}
				className={cn(
					"flex flex-col overflow-hidden",
					long &&
						"max-sm:inset-0 max-sm:h-dvh max-sm:max-h-none max-sm:w-full max-sm:translate-0 max-sm:rounded-none sm:top-[10dvh] sm:translate-y-0",
				)}
				data-behaviour="form-dialog"
				data-testid={testId}
				aria-busy={working}
				onOpenAutoFocus={(e) => {
					const field = (
						form.current?.querySelector("[data-first-field]") ?? form.current
					)?.querySelector<HTMLElement>(
						`${FIELD}, [data-first-field] [role=radio][data-state=checked]`,
					);
					if (!field) {
						if (form.current) focusLateField(form.current);
						return;
					}
					e.preventDefault();
					field.focus({ preventScroll: true });
				}}
				onCloseAutoFocus={(e) => {
					onCloseAutoFocus?.(e);
					const kept = e.defaultPrevented;
					e.preventDefault();
					if (!kept) returnFocus(home);
				}}
			>
				<DialogHeader>
					<DialogTitle className="break-words">{title}</DialogTitle>
					{description && <DialogDescription>{description}</DialogDescription>}
					{above}
				</DialogHeader>
				<form
					ref={form}
					className="flex min-h-0 flex-1 flex-col gap-4"
					onSubmit={submit}
					onInput={() => setTyped(true)}
					// Capture: a Radix checkbox stops its click from bubbling.
					onClickCapture={(e) => {
						if ((e.target as Element).closest?.(PICKED)) setTyped(true);
					}}
					noValidate
				>
					<DialogBody>
						{children}
						<MutationError error={shownError} />
					</DialogBody>
					<DialogFooter className="shrink-0 items-center">
						{back && (
							<Button
								type="button"
								variant="secondary"
								{...busy}
								className={cn("aria-disabled:opacity-50", !note && "mr-auto")}
								onClick={() => !running.current && back()}
								data-testid={testId && `${testId}-back`}
							>
								Back
							</Button>
						)}
						{note && (
							<span className="mr-auto text-meta text-text-2">{note}</span>
						)}
						<Button
							type="button"
							variant="secondary"
							{...busy}
							className="aria-disabled:opacity-50"
							onClick={leave}
							data-testid={testId && `${testId}-cancel`}
						>
							Cancel
						</Button>
						{second && (
							<Button
								type="button"
								variant="secondary"
								{...busy}
								className="aria-disabled:opacity-50"
								disabled={second.disabled}
								onClick={() => void run("second", second.onClick)}
								data-testid={second.testId ?? (testId && `${testId}-second`)}
							>
								{mark("second")}
								{second.label}
							</Button>
						)}
						<Button
							type="submit"
							variant="primary"
							{...busy}
							className="aria-disabled:opacity-50"
							disabled={submitDisabled}
							data-testid={submitTestId ?? (testId && `${testId}-submit`)}
						>
							{mark("main")}
							{submitLabel}
						</Button>
					</DialogFooter>
				</form>
				<Confirm
					open={asking}
					onOpenChange={setAsking}
					title="Discard changes?"
					description="What you typed here is not saved."
					confirmLabel="Discard"
					onConfirm={async () => onOpenChange(false)}
					testId={testId && `${testId}-discard`}
				/>
			</DialogContent>
		</Dialog>
	);
}
