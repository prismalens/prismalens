// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useIsFetching } from "@tanstack/react-query";
import { useLocation } from "@tanstack/react-router";
import { Loader } from "lucide-react";
import { useEffect, useRef } from "react";
import { frameless } from "@/components/Sidebar";
import { f2Mode } from "@/design/f2-live";
import { useNow } from "@/hooks/use-now";
import { lineAsOf, useStreamStatus } from "@/lib/api/live-refresh";
import { connectionWord } from "@/lib/connection-word";
import { formatClock } from "@/lib/format-time";

const SLOW_MS = 3_000;
/** Over the page, not above it: nothing moves when it comes or goes. */
const OVER = "pointer-events-none fixed top-[calc(var(--header-h)+0.5rem)] left-[calc(50%+var(--sidebar-w)/2)] z-30 flex h-7 max-w-[calc(100vw-1.5rem)] -translate-x-1/2 items-center gap-2 whitespace-nowrap rounded-control bg-surface-3 px-3 text-meta text-text-1 shadow-(--shadow-raised)";

/**
 * One line at the top of the main area while the change stream is down
 * (study-v2 §6): amber, static, gone on reconnect. Every page shows it, a
 * thread's too, once a drop is seen (#1101 category 12). While it shows, every
 * breathing loop holds still (motion.css, `data-reconnecting`).
 */
export function ReconnectLine() {
	const status = useStreamStatus();
	const now = useNow(1_000);
	// The device saying it is offline shows the line by itself, whatever the stream last reported.
	const offlineSince = useRef<number | null>(null);
	const offline = now !== null && navigator.onLine === false;
	if (!offline) offlineSince.current = null;
	else offlineSince.current ??= now;
	const asOf =
		now === null ? null : (lineAsOf(status, now) ?? offlineSince.current);
	// Threads asked for and still not here: said, or grey bars look like a fault.
	const waits = useIsFetching({ predicate: (q) => q.state.status === "pending" && /^\[\["(threads","feed|investigations","get)"\]/.test(JSON.stringify(q.queryKey)) });
	const slowSince = useRef<number | null>(null);
	if (!f2Mode() || !waits || now === null) slowSince.current = null;
	else slowSince.current ??= now;
	const slow = asOf === null && now !== null && slowSince.current !== null && now - slowSince.current >= SLOW_MS;
	const bare = frameless(useLocation({ select: (l) => l.pathname }));
	const shown = (asOf !== null || slow) && !bare;
	useEffect(() => {
		const root = document.documentElement;
		root.style.setProperty("--reconnect-h", shown && !f2Mode() ? "28px" : "0px");
		root.toggleAttribute("data-reconnecting", shown);
		return () => {
			root.style.setProperty("--reconnect-h", "0px");
			root.removeAttribute("data-reconnecting");
		};
	}, [shown]);
	if (!shown) return null;
	if (asOf === null)
		return (
			<div role="status" className={OVER} data-testid="slow-line">
				<Loader aria-hidden className="size-3.5 text-text-3" />
				Slow connection, still loading
			</div>
		);
	return (
		<div
			role="status"
			className={f2Mode() ? OVER : "fixed inset-x-0 top-(--header-h) z-30 flex h-7 items-center gap-2 bg-surface-1 px-4 text-meta text-text-2 md:top-0 md:left-(--sidebar-w) md:px-6"}
			data-title-row={!f2Mode() || undefined}
			data-testid="reconnect-line"
		>
			<span aria-hidden className="h-3 w-[3px] shrink-0 rounded-full bg-warn" />
			<span className="max-md:hidden">
				Connection lost, retrying. What you see is as of {formatClock(asOf)}.
			</span>
			{/* The phone header says the word; this line says why (#1101 category 5). */}
			<span className="truncate md:hidden" data-testid="reconnect-line-why">
				{now !== null && connectionWord(status, now, navigator.onLine).reason}
			</span>
		</div>
	);
}
