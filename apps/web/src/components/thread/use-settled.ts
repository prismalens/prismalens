// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	SettledInfo,
	ThreadRow,
	ThreadStatusInfo,
} from "@prismalens/wire";
import { useEffect, useState } from "react";
import type { SettledNow } from "@/components/shell/SettleDialog";
import { useHost } from "@/lib/host/session";
import { openRow } from "@/lib/open-row";

/** This page's own settle or reopen; `answeredAt` once the server took it. */
type Here = { now: SettledNow | null; answeredAt: number | null };

/**
 * Whether the open thread is settled, and why: the server's newest answer. This page's own press
 * stands in only until the first answer read after the server took it.
 */
export function useSettled(
	id: string,
	server: { info: ThreadStatusInfo | undefined; readAt: number },
	feedRow: ThreadRow | undefined,
	live: boolean,
) {
	const host = useHost();
	const [here, setHere] = useState<Here | null>(null);
	const [undo, setUndo] = useState<SettledNow["undo"]>(undefined);
	const standsIn =
		!!here && (here.answeredAt === null || server.readAt <= here.answeredAt);
	const settled = live
		? null
		: standsIn
			? here.now && ownSettle(here.now)
			: serverSettled(server.info, feedRow);

	const rowSettled = !!settled || feedRow?.section === "settled";
	useEffect(() => {
		if (rowSettled) openRow.settled(host, id, feedRow);
		else if (feedRow) openRow.stands(host, feedRow);
	}, [host, id, rowSettled, feedRow]);
	useEffect(() => () => openRow.left(host, id), [host, id]);

	return {
		settled,
		undo:
			undo && undo.previous[0]?.settleActionId === settled?.actionId
				? undo
				: undefined,
		onSettled: (now: SettledNow | undefined) => {
			setUndo(now?.undo);
			setHere(
				now ? { now, answeredAt: now.answered ? Date.now() : null } : null,
			);
		},
		/** The menu's echo: null at once and again when the server took it, undefined when it failed. */
		onUnsettled: (at: null | undefined, answered = false) =>
			setHere(
				at === null
					? { now: null, answeredAt: answered ? Date.now() : null }
					: null,
			),
		onReopened: () => setHere({ now: null, answeredAt: Date.now() }),
	};
}

function ownSettle({ at, undo }: SettledNow): SettledInfo {
	const ends = undo && {
		wakes: undo.ended.wakes,
		watches: undo.ended.watches,
	};
	return {
		by: "person",
		at,
		actionId: undo?.previous[0]?.settleActionId ?? null,
		...(undo ? { undoUntil: undo.undoUntil } : {}),
		...(ends ? { ends } : {}),
	};
}

function serverSettled(
	info: ThreadStatusInfo | undefined,
	feedRow: ThreadRow | undefined,
): SettledInfo | null {
	if (info)
		return (
			info.settled ??
			(info.settledAt ? { by: null, at: info.settledAt, actionId: null } : null)
		);
	return feedRow?.section === "settled" && feedRow.settledAt
		? { by: null, at: feedRow.settledAt, actionId: null }
		: null;
}
