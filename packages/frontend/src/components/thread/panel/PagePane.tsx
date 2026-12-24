// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	type Artifact,
	type CanonicalEvent,
	rowKey,
} from "@prismalens/contracts";
import { useQuery } from "@tanstack/react-query";
import { X } from "lucide-react";
import { useEffect, useRef } from "react";
import {
	ICON_BUTTON,
	PageFrame,
	SaveButton,
	usePageSave,
} from "@/components/run/ArtifactCard";
import { Hint } from "@/components/shared/Hint";
import { Loading, Problem } from "@/components/shared/State";
import { orpc } from "@/lib/api/orpc-client";
import { formatClock } from "@/lib/format-time";
import { PaneUnavailable } from "./PaneBodies";

let opener: HTMLElement | null = null;

/** The control that opened the Page pane; Escape gives it focus back. */
export function rememberPageOpener(el: HTMLElement | null) {
	opener = el;
}

const GONE = "This page is no longer in this thread.";
const GONE_WHY =
	"The link names a page this thread doesn’t hold, or its run was removed. A newer page is never shown in its place.";

/** The page the loaded events hold at `key`. */
export function pageAt(
	events: readonly CanonicalEvent[],
	key: string,
): Artifact | undefined {
	const event = events.find(
		(e) => e.kind === "artifact_published" && rowKey(e.branchId, e.seq) === key,
	);
	return event?.kind === "artifact_published" ? event.artifact : undefined;
}

/** The page published at `key`, from the loaded events, else read whole from the thread's history. */
function usePageAt(o: {
	threadId: string;
	pageKey: string;
	events: readonly CanonicalEvent[];
	gen: number | undefined;
}) {
	const loaded = o.events.find(
		(e) =>
			e.kind === "artifact_published" &&
			rowKey(e.branchId, e.seq) === o.pageKey,
	);
	const query = useQuery({
		...orpc.investigations.eventFull.queryOptions({
			input: { id: o.threadId, gen: o.gen ?? 0, key: o.pageKey },
		}),
		enabled: !loaded && o.gen !== undefined,
		retry: false,
	});
	const event = loaded ?? query.data?.event;
	const missing =
		(!!event && event.kind !== "artifact_published") ||
		(query.error as { code?: string } | null)?.code === "NOT_FOUND";
	return {
		artifact: event?.kind === "artifact_published" ? event.artifact : null,
		missing,
		failed: !!query.error && !missing,
		retry: () => void query.refetch(),
	};
}

/** A page an agent published, beside the chat; Escape closes it. */
export function PagePane({
	threadId,
	pageKey,
	events,
	gen,
	onClose,
}: {
	threadId: string;
	pageKey: string;
	events: readonly CanonicalEvent[];
	/** The open window's generation; undefined until it has opened. */
	gen: number | undefined;
	onClose: () => void;
}) {
	const at = usePageAt({ threadId, pageKey, events, gen });
	const close = () => {
		onClose();
		if (opener?.isConnected) opener.focus();
		opener = null;
	};
	const body = at.artifact ? (
		<PageView artifact={at.artifact} onClose={close} />
	) : at.missing ? (
		<PaneUnavailable title={GONE} why={GONE_WHY} testId="page-pane-gone" />
	) : at.failed ? (
		<Problem text="Couldn’t read this page." onRetry={at.retry} />
	) : (
		<Loading />
	);
	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: Escape anywhere in the pane closes it.
		<div
			className="flex min-h-0 flex-1 flex-col"
			onKeyDown={(e) => {
				if (e.key !== "Escape") return;
				e.stopPropagation();
				close();
			}}
			data-testid="page-pane"
		>
			{body}
		</div>
	);
}

function PageView({
	artifact,
	onClose,
}: {
	artifact: Artifact;
	onClose: () => void;
}) {
	const { page, save, problem } = usePageSave(artifact);
	const closeRef = useRef<HTMLButtonElement>(null);
	// Focus lands in the pane so Escape reaches it; the frame itself never takes keys.
	useEffect(() => closeRef.current?.focus(), []);
	return (
		<div className="flex min-h-0 flex-1 flex-col gap-1.5 px-3 pt-2.5 pb-3">
			<div className="flex min-w-0 items-center gap-3">
				<span className="flex min-w-0 flex-1 flex-col">
					<span
						className="truncate font-semibold"
						data-testid="page-pane-title"
					>
						{artifact.title}
					</span>
					<span className="text-meta text-text-3">
						Published at {formatClock(artifact.at)}.
					</span>
				</span>
				{page && <SaveButton title={artifact.title} onSave={save} />}
				<Hint label="Close" keys={["Esc"]}>
					<button
						ref={closeRef}
						type="button"
						aria-label={`Close ${artifact.title}`}
						onClick={onClose}
						className={ICON_BUTTON}
						data-testid="page-pane-close"
					>
						<X className="size-4" aria-hidden />
					</button>
				</Hint>
			</div>
			<PageFrame
				title={artifact.title}
				page={page}
				className="min-h-0 flex-1"
				testId="page-pane-frame"
			/>
			{problem}
		</div>
	);
}
