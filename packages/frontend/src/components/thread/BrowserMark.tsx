// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Globe } from "lucide-react";
import { useEffect, useEffectEvent, useRef } from "react";
import { Hint } from "@/components/shared/Hint";
import {
	useBrowserSettings,
	useBrowserStatus,
} from "@/lib/api/hooks/use-browser-orpc";
import { hasDesktopBrowser } from "./panel/panel-links";
import { pickBrowserTab } from "./panel/thread-browser";

/**
 * The agent has a browser tab the panel doesn't show (#1411): one click shows it. Also opens the
 * panel when the agent asks to, in a window already on this thread and without taking focus.
 */
export function BrowserMark({
	threadId,
	shown,
	phone,
	onShow,
}: {
	threadId: string;
	/** The panel is on the browser now. */
	shown: boolean;
	phone: boolean;
	onShow: () => void;
}) {
	// biome-ignore lint/plugin: no answer yet, or a failed read, means no mark; the pane says why.
	const { data } = useBrowserStatus(threadId, { live: true });
	// A click on a link reads this from the cache (`browserLinks`).
	useBrowserSettings(hasDesktopBrowser());
	const serial = data ? (data.show?.serial ?? 0) : null;
	// An ask from before this page read the thread opens nothing.
	const seen = useRef<{ thread: string; serial: number } | null>(null);
	const onAsk = useEffectEvent(() => {
		if (!data?.show) return;
		pickBrowserTab(threadId, data.show.tab);
		if (!shown) onShow();
	});
	useEffect(() => {
		if (serial === null) return;
		const last = seen.current?.thread === threadId ? seen.current.serial : null;
		seen.current = { thread: threadId, serial };
		if (last !== null && serial > last) onAsk();
	}, [serial, threadId]);

	if (!data?.agentOpen || shown) return null;
	const words = "Agent has a browser tab open";
	const icon = <Globe className="size-3.5 text-text-3" aria-hidden />;
	// Pages stay on the host: any other device hears of the tab and cannot open it.
	if (!data.canDrive)
		return (
			<Hint label="Agent has a browser tab open on the host">
				<span
					role="img"
					aria-label="Agent has a browser tab open on the host"
					className="inline-flex shrink-0 items-center gap-1.5 rounded-control text-meta text-text-2 max-sm:min-h-11 max-sm:px-1.5"
					data-testid="browser-mark"
				>
					{icon}
				</span>
			</Hint>
		);
	return (
		<Hint label={`${words}. Show it.`}>
			<button
				type="button"
				aria-label={`Show browser: ${words.toLowerCase()}`}
				className="inline-flex shrink-0 items-center gap-1.5 rounded-control text-meta text-text-2 max-sm:min-h-11 max-sm:min-w-11 max-sm:justify-center h-7 bg-surface-2 px-2 transition-colors duration-(--dur-instant) hover:bg-surface-3 hover:text-text-1"
				onClick={() => {
					if (data.agentTab) pickBrowserTab(threadId, data.agentTab);
					onShow();
				}}
				data-testid="browser-mark"
			>
				{icon}
				{!phone && "Show browser"}
			</button>
		</Hint>
	);
}
