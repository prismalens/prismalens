// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	createToaster,
	Toast,
	ToastAction,
	ToastClose,
	ToastDescription,
	type ToastData as ToastItem,
	ToastRegion,
	ToastTitle,
} from "@ui-sdk/react/toast";
import { X } from "lucide-react";
import { DismissableLayer } from "radix-ui/internal";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { TOAST, TOAST_TEXT, TOAST_TITLE } from "@/components/ui/toast-look";
import { openAttentionToast } from "@/lib/attention/attention-toasts";
import {
	dataOf,
	type ToastButton,
	type ToastInput,
	toaster,
} from "@/lib/toast";
import { cn } from "@/lib/utils";

/**
 * The region draws in the top layer, outside the corner's flow, so it tells the corner how
 * high the toasts stand: a floating card sits above them.
 */
function liftCards(region: HTMLElement | null) {
	const list = region?.firstElementChild;
	if (!list) return;
	const root = document.documentElement.style;
	const seen = new ResizeObserver(() =>
		list.clientHeight
			? root.setProperty("--toasts", `${list.clientHeight + 8}px`)
			: root.removeProperty("--toasts"),
	);
	seen.observe(list);
	return () => {
		seen.disconnect();
		root.removeProperty("--toasts");
	};
}

const queue = toaster.drawWith(createToaster());

/** A closing toast whose successor is up leaves at once, so the two never stand together. */
const replaced = (t: ToastItem) =>
	queue
		.toasts()
		.some((o) => o.order > t.order && dataOf(o).kind === dataOf(t).kind);

/** The app's toasts: one notice at most, and another thread's event beside it. */
export function ToastLayer() {
	return (
		<ToastRegion
			toaster={queue}
			aria-label="Notifications (F8)"
			shortcut="F8"
			maxVisible={Number.POSITIVE_INFINITY}
			// An open dialog hides the rest of the page from screen readers, not its notices.
			data-radix-aria-hidden-exclude=""
			className="pointer-events-none fixed right-0 bottom-(--toast-clear,0px) z-[100] max-h-screen w-full p-4 md:max-w-[420px] [&>ol]:pointer-events-auto [&>ol]:flex [&>ol]:flex-col-reverse [&>ol]:gap-2"
			ref={liftCards}
			// The dialogs and menus are still Radix's: a press on a toast must not close them.
			render={(props) => (
				<DismissableLayer.Branch asChild>
					<section {...props} />
				</DismissableLayer.Branch>
			)}
		>
			{(t, { leaving }) => (leaving && replaced(t) ? null : <Drawn t={t} />)}
		</ToastRegion>
	);
}

function Drawn({ t }: { t: ToastItem }) {
	const data = dataOf(t);
	return (
		<Toast
			data-float="toast"
			data-testid={data.kind === "thread" ? "attention-toast" : undefined}
			// The newest is first in the page: it draws over the older one's shadow.
			className={cn(TOAST, "z-[calc(100-var(--toast-index,0))]")}
			render={(props) => (
				<DismissableLayer.Root
					asChild
					onEscapeKeyDown={(e) => {
						// Radix hands Escape to the newest layer. A kit popup holding focus closes itself
						// (`data-escape="own"`); any other popup still takes the toast's Escape first.
						const at = e.target instanceof Element ? e.target : null;
						if (at?.closest('[data-escape="own"]')) e.preventDefault();
						else queue.dismiss(t.id);
					}}
				>
					<li {...props} />
				</DismissableLayer.Root>
			)}
		>
			{data.kind === "thread" ? (
				<button
					type="button"
					aria-label={[t.description, t.title].filter(Boolean).join(". ")}
					className="flex min-w-0 flex-col items-start text-left focus-visible:ring-2 focus-visible:ring-accent"
					onClick={() => openAttentionToast(t.id, data.threadId)}
				>
					<ToastTitle className={TOAST_TITLE} />
					<ToastDescription className={TOAST_TEXT} />
				</button>
			) : (
				<>
					<div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
						<ToastTitle className={TOAST_TITLE} />
						<Words
							text={t.description as ToastInput["description"]}
							button={data.button}
						/>
					</div>
					{data.button && <Press button={data.button} />}
				</>
			)}
			<ToastClose
				aria-label="Close"
				// A failure stays until dismissed, and a phone has no hover to show this.
				className="absolute top-1/2 right-1.5 flex size-6 -translate-y-1/2 items-center justify-center rounded-control text-text-3 opacity-0 transition-opacity duration-(--dur-fast) hover:text-text-1 focus:opacity-100 group-hover:opacity-100 group-data-[type=error]:opacity-100"
			>
				<X className="size-3.5" />
			</ToastClose>
		</Toast>
	);
}

/** Past the SDK's longest wait (400 ms) before it reads a toast's text aloud. */
const SPOKEN_MS = 1_000;

/**
 * The SDK announces the title's and description's text alone, so the button's words stand there
 * until they are spoken; after that a reader on the page meets them once, on the button.
 */
function Words({ text, button }: { text?: string; button?: ToastButton }) {
	const says = button && (button.says ?? button.label);
	const [spoken, setSpoken] = useState(false);
	useEffect(() => {
		const t = setTimeout(() => setSpoken(true), SPOKEN_MS);
		return () => clearTimeout(t);
	}, []);
	if (!text && !says) return null;
	return (
		<ToastDescription className={text ? TOAST_TEXT : "sr-only"}>
			{text}
			{says && !spoken && <span className="sr-only"> {says}</span>}
		</ToastDescription>
	);
}

function Press({ button }: { button: ToastButton }) {
	return (
		<ToastAction
			data-testid={button.testId}
			className={cn(
				"shrink-0",
				!button.secondary &&
					"inline-flex h-6 items-center justify-center rounded-control bg-surface-3 px-2 text-meta font-medium transition-colors duration-(--dur-instant) hover:bg-surface-4",
			)}
			render={
				button.secondary
					? (props) => <Button size="sm" variant="secondary" {...props} />
					: undefined
			}
		/>
	);
}
