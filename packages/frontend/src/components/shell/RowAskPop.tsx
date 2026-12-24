// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { X } from "lucide-react";
import { type ReactNode, type RefObject, useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { fact } from "@/components/kit/fact";
import { StatusMark } from "@/components/shell/ThreadStatus";
import type { ListNode } from "@/lib/thread-list";
import type { RowAskEntry, RowAskState } from "./RowAsk";
import { RowAsk } from "./RowAskCard";
import { RowCard } from "./RowCard";
import { rowTitle } from "./ThreadStatus";

/** A press that lands as the card appears was meant for what was there before. */
const ARM_MS = 400;
function Armed({ children }: { children: ReactNode }) {
	const box = useRef<HTMLDivElement>(null);
	useEffect(() => {
		const el = box.current;
		if (!el) return;
		const drop = (e: Event) => {
			e.stopPropagation();
			e.preventDefault();
		};
		el.addEventListener("click", drop, true);
		const armed = setTimeout(
			() => el.removeEventListener("click", drop, true),
			ARM_MS,
		);
		return () => {
			clearTimeout(armed);
			el.removeEventListener("click", drop, true);
		};
	}, []);
	return <div ref={box}>{children}</div>;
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
	const t = node.thread;
	const text = t.latestText?.trim();
	const body = (
		<>
			<p className="flex items-center gap-1.5 pb-1.5 text-meta text-text-2">
				<StatusMark
					status={entry.ask.kind === "question" ? "question" : "approval"}
				/>
				<span className="min-w-0 truncate" {...fact("title")}>
					{rowTitle(node)}
					{t.projectName && (
						<span className="text-text-3"> · {t.projectName}</span>
					)}
				</span>
			</p>
			<RowAsk
				state={ask}
				ended={entry.ended}
				accessLevel={entry.accessLevel}
				now={now}
				count={count}
				openHref={onOpen}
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
				className="floating pointer-events-auto fixed inset-x-2 bottom-2 z-50 max-h-[70dvh] overflow-y-auto rounded-pool p-3"
			>
				<button
					type="button"
					aria-label="Close"
					onClick={onClose}
					className="float-right -mt-3 -mr-3 flex size-11 items-center justify-center text-text-3"
				>
					<X aria-hidden className="size-4" />
				</button>
				{body}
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
			<Armed>{body}</Armed>
		</RowCard>
	);
}
