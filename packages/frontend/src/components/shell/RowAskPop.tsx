// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { X } from "lucide-react";
import {
	type ReactNode,
	type RefObject,
	useEffect,
	useRef,
	useState,
} from "react";
import { createPortal } from "react-dom";
import { fact } from "@/components/kit/fact";
import { StatusMark } from "@/components/shell/ThreadStatus";
import { Button } from "@/components/ui/button";
import { listenKeys } from "@/hooks/use-global-shortcuts";
import type { ListNode } from "@/lib/thread-list";
import type { RowAskEntry, RowAskState } from "./RowAsk";
import { RowAsk } from "./RowAskCard";
import { RowCard } from "./RowCard";
import { rowTitle } from "./ThreadStatus";
import { useAskKeys } from "./use-row-pop";

/** A press or a key that lands as an ask appears was meant for what was there before. */
const ARM_MS = 400;
function Armed({
	ask,
	sheet = false,
	children,
}: {
	ask: RowAskState;
	/** A phone's sheet opens by a tap of its own, so taps on that first ask count at once. */
	sheet?: boolean;
	children: ReactNode;
}) {
	const box = useRef<HTMLDivElement>(null);
	const [armed, setArmed] = useState<string>();
	const id = ask.ask?.askId;
	const first = useRef(id);
	const ready = armed !== undefined && armed === id;
	const pressable = ready || (sheet && id === first.current);
	useAskKeys(ready, ask);
	useEffect(() => {
		const timer = setTimeout(() => setArmed(id), ARM_MS);
		return () => clearTimeout(timer);
	}, [id]);
	useEffect(() => {
		const el = box.current;
		if (!el || pressable) return;
		const drop = (e: Event) => {
			e.stopPropagation();
			e.preventDefault();
		};
		el.addEventListener("click", drop, true);
		return () => el.removeEventListener("click", drop, true);
	}, [pressable]);
	return <div ref={box}>{children}</div>;
}

/** Escape closes the sheet alone: the drawer it stands in would take the key on the document. */
function useSheetEscape(on: boolean, onClose: () => void) {
	const close = useRef(onClose);
	close.current = onClose;
	useEffect(() => {
		if (!on) return;
		return listenKeys(
			(e) => {
				if (e.key !== "Escape" || e.isComposing) return;
				e.preventDefault();
				e.stopImmediatePropagation();
				close.current();
			},
			{ capture: true },
		);
	}, [on]);
}

/** A row's waiting ask, answerable beside the row; on a phone, one sheet at the foot. */
export function RowAskPop({
	node,
	ask,
	entry,
	count,
	now,
	phone,
	anchor,
	hold,
	onOpen,
	onClose,
}: {
	node: ListNode;
	ask: RowAskState;
	entry: RowAskEntry;
	count: number;
	now: number;
	phone: boolean;
	anchor: RefObject<HTMLElement | null>;
	hold: {
		onPointerEnter: () => void;
		onPointerLeave: () => void;
		onPointerDownCapture: () => void;
	};
	onOpen: () => void;
	onClose: () => void;
}) {
	useSheetEscape(phone, onClose);
	const t = node.thread;
	const text = t.latestText?.trim();
	const body = (
		<>
			<div className="flex items-center gap-1.5 pb-1.5 text-meta text-text-2">
				<StatusMark
					status={entry.ask.kind === "question" ? "question" : "approval"}
				/>
				<span
					className="line-clamp-2 min-w-0 flex-1 wrap-break-word"
					{...fact("title")}
				>
					{rowTitle(node)}
					{t.projectName && (
						<span className="text-text-3"> · {t.projectName}</span>
					)}
				</span>
				{/* A tap on the row opened this card, so the way to the thread is here. */}
				<Button
					variant="text"
					size="sm"
					className="hidden shrink-0 touch:inline-flex max-md:inline-flex"
					onClick={() => {
						onClose();
						onOpen();
					}}
					data-go=""
					data-testid="row-ask-open"
				>
					Open thread
				</Button>
				{phone && (
					<button
						type="button"
						aria-label="Close"
						onClick={onClose}
						className="-my-2 -mr-2 flex size-11 shrink-0 items-center justify-center text-text-3"
					>
						<X aria-hidden className="size-4" />
					</button>
				)}
			</div>
			<RowAsk
				// What was typed belongs to one ask, never to the next.
				key={entry.ask.askId}
				state={ask}
				ended={entry.ended}
				accessLevel={entry.accessLevel}
				now={now}
				count={count}
				openHref={onOpen}
				inProject={!!t.projectName}
				agent={t.harness}
				said={t.harness && text ? { agent: t.harness, text } : null}
			/>
		</>
	);
	if (phone)
		return createPortal(
			<div
				role="dialog"
				aria-label="Waiting ask"
				data-testid="row-ask-card"
				className="floating pointer-events-auto fixed inset-x-2 bottom-2 z-50 max-h-[70dvh] overflow-x-hidden overflow-y-auto rounded-pool p-3 [--glass:var(--surface-2)]"
			>
				<Armed ask={ask} sheet>
					{body}
				</Armed>
			</div>,
			// A popover is a dialog too, but its place on screen would hold the sheet inside it.
			anchor.current?.closest("[role=dialog]:not([data-float])") ??
				document.body,
		);
	return (
		<RowCard
			anchor={anchor}
			side="right"
			label="Waiting ask"
			testId="row-ask-card"
			onClose={onClose}
			hold={hold}
		>
			<Armed ask={ask}>{body}</Armed>
		</RowCard>
	);
}
