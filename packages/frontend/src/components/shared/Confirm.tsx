// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	type MouseEvent,
	type ReactNode,
	useId,
	useRef,
	useState,
} from "react";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { buttonVariants } from "@/components/ui/button";
import { DialogBody } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { focusHome, returnFocus } from "@/lib/return-focus";
import { MutationError } from "./MutationError";
import { RingTick, useRingTick } from "./RingTick";

export interface ConfirmProps {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	/** The question, with the verb and the thing: "Remove demo-shop?". */
	title: string;
	/** What is lost, what stops, what stays. A `ul` in it reads as plain rows. */
	description: ReactNode;
	/** `danger` (red, focus on Cancel) when something is lost for good or safety is lowered. */
	tone?: "danger" | "plain";
	/** The title's verb, never OK, Yes or Continue. */
	confirmLabel: string;
	/** The dialog closes when this resolves and shows a rejection inside. */
	onConfirm: () => Promise<unknown>;
	/** Another real action, drawn between Cancel and the main button; it settles the same way. */
	second?: { label: string; onConfirm: () => Promise<unknown> };
	/** Holds the actions while something the body needs is missing. */
	isLoading?: boolean;
	/** A failure from outside the dialog's own actions, such as a preview that did not load. */
	error?: Error | string | null;
	/** Typed before the actions enable; only for resetting or removing the whole app's data. */
	confirmWord?: string;
	/** Extra body: an impact summary, a list of what goes with it. */
	children?: ReactNode;
	/** On the dialog; its buttons add `-cancel`, `-second` and `-ok`. */
	testId?: string;
}

/** The one confirm: GUIDELINES.md "Dialogs" holds when to use it and its rules. */
export function Confirm({
	open,
	onOpenChange,
	title,
	description,
	tone = "danger",
	confirmLabel,
	onConfirm,
	second,
	isLoading = false,
	error,
	confirmWord,
	children,
	testId,
}: ConfirmProps) {
	const [typed, setTyped] = useState("");
	const [working, setWorking] = useState(false);
	const [pressed, setPressed] = useState<"main" | "second">("main");
	const [failure, setFailure] = useState<Error | null>(null);
	// Read while rendering: a menu item that opened this is gone by the first effect.
	const [home, setHome] = useState(() => (open ? focusHome() : []));
	const [seen, setSeen] = useState(open);
	if (open !== seen) {
		setSeen(open);
		setTyped("");
		setFailure(null);
		if (open) setHome(focusHome());
	}
	const running = useRef(false);
	const main = useRef<HTMLButtonElement>(null);
	const inputId = useId();
	const shownError =
		failure ?? (typeof error === "string" ? new Error(error) : error);
	const ring = useRingTick(working, !!failure);
	const held = isLoading || (!!confirmWord && typed !== confirmWord);

	const close = () => {
		if (!running.current) onOpenChange(false);
	};
	const run =
		(which: "main" | "second", action: () => Promise<unknown>) =>
		async (event: MouseEvent) => {
			// The button's own press would close the dialog before the work settles.
			event.preventDefault();
			if (running.current) return;
			running.current = true;
			setFailure(null);
			setPressed(which);
			setWorking(true);
			try {
				await action();
				running.current = false;
				close();
			} catch (e) {
				setFailure(e instanceof Error ? e : new Error(String(e)));
			} finally {
				running.current = false;
				setWorking(false);
			}
		};
	// Not `disabled` while working: that drops focus, and the same button must be ready to retry.
	const busy = { "aria-disabled": working || undefined };
	const mark = (which: "main" | "second") =>
		ring && pressed === which && <RingTick state={ring} />;

	return (
		<AlertDialog open={open} onOpenChange={(next) => !next && close()}>
			<AlertDialogContent
				className="flex flex-col overflow-hidden"
				data-behaviour="confirm"
				data-testid={testId}
				data-tone={tone}
				aria-busy={working}
				onOutsideClick={close}
				onOpenAutoFocus={(e) => {
					if (tone === "danger" || held) return;
					e.preventDefault();
					main.current?.focus({ preventScroll: true });
				}}
				onCloseAutoFocus={(e) => {
					e.preventDefault();
					returnFocus(home);
				}}
			>
				<AlertDialogHeader>
					<AlertDialogTitle className="break-words">{title}</AlertDialogTitle>
				</AlertDialogHeader>

				<DialogBody className="-mt-4">
					<AlertDialogDescription asChild>
						{/* What goes with it reads as rows, never a bulleted list. */}
						<div className="space-y-2 text-body text-text-2 [&_li]:py-1 [&_li]:text-text-1 [&_ul]:list-none [&_ul]:p-0">
							{description}
						</div>
					</AlertDialogDescription>

					{children}

					{confirmWord && (
						<div className="space-y-2">
							<Label htmlFor={inputId}>
								Type{" "}
								<span className="font-mono text-text-1">{confirmWord}</span> to
								confirm
							</Label>
							<Input
								id={inputId}
								value={typed}
								onChange={(e) => setTyped(e.target.value)}
								placeholder={confirmWord}
								autoComplete="off"
								className="font-mono"
							/>
						</div>
					)}

					<MutationError error={shownError} />
				</DialogBody>

				<AlertDialogFooter>
					<AlertDialogCancel
						{...busy}
						className="aria-disabled:opacity-50"
						data-testid={testId && `${testId}-cancel`}
					>
						Cancel
					</AlertDialogCancel>
					{second && (
						<AlertDialogAction
							{...busy}
							onClick={run("second", second.onConfirm)}
							className={buttonVariants({
								variant: "secondary",
								className: "aria-disabled:opacity-50",
							})}
							disabled={held}
							data-testid={testId && `${testId}-second`}
						>
							{mark("second")}
							{second.label}
						</AlertDialogAction>
					)}
					<AlertDialogAction
						ref={main}
						{...busy}
						onClick={run("main", onConfirm)}
						className={buttonVariants({
							variant: tone === "danger" ? "danger-fill" : "primary",
							className: "aria-disabled:opacity-50",
						})}
						disabled={held}
						data-testid={testId && `${testId}-ok`}
					>
						{mark("main")}
						{confirmLabel}
					</AlertDialogAction>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}
