// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Globe } from "lucide-react";
import { useEffect, useEffectEvent, useRef } from "react";
import { KitPopover } from "@/components/kit/Popover";
import { Hint } from "@/components/shared/Hint";
import { SPLIT_PANES, useMediaQuery } from "@/hooks/use-media-query";
import {
	useBrowserSettings,
	useBrowserStatus,
} from "@/lib/api/hooks/use-browser-orpc";
import { useHost } from "@/lib/host/session";
import { cn } from "@/lib/utils";
import { hasDesktopBrowser } from "./panel/panel-links";
import { pickBrowserTab } from "./panel/thread-browser";

const BUTTON =
	"inline-flex h-7 shrink-0 items-center gap-1.5 rounded-control bg-surface-2 text-meta text-text-2 transition-colors duration-(--dur-instant) hover:bg-surface-3 hover:text-text-1 max-sm:min-h-11 max-sm:min-w-11 max-sm:justify-center";

/**
 * The agent has a browser tab the panel doesn't show (#1411): one click shows it. Also opens the
 * panel when the agent asks to, where it sits beside the thread: a narrower window's panel covers the
 * composer and takes its focus, so there the mark is all that shows.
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
	const host = useHost();
	// biome-ignore lint/plugin: no answer yet, or a failed read, means no mark; the pane says why.
	const { data } = useBrowserStatus(threadId, { live: true });
	// A click on a link reads this from the cache (`browserLinks`).
	useBrowserSettings(hasDesktopBrowser());
	const serial = data ? (data.show?.serial ?? 0) : null;
	// An ask from before this page read the thread opens nothing.
	const beside = useMediaQuery(SPLIT_PANES);
	const seen = useRef<{ thread: string; serial: number } | null>(null);
	const onAsk = useEffectEvent(() => {
		if (!data?.show) return;
		pickBrowserTab(host, threadId, data.show.tab);
		if (!shown && beside) onShow();
	});
	useEffect(() => {
		if (serial === null) return;
		const last = seen.current?.thread === threadId ? seen.current.serial : null;
		seen.current = { thread: threadId, serial };
		if (last !== null && serial > last) onAsk();
	}, [serial, threadId]);

	if (!data?.agentOpen || shown) return null;
	const words = "Agent has a browser tab open";
	const away = `${words} on the host`;
	const icon = <Globe className="size-3.5 text-text-3" aria-hidden />;
	// Pages stay on the host: any other device hears of the tab and cannot open it.
	if (!data.canDrive)
		return (
			<KitPopover
				family="menu"
				label={away}
				trigger={
					<button
						type="button"
						aria-label={away}
						className={cn(BUTTON, "w-7 justify-center")}
						data-testid="browser-mark"
					>
						{icon}
					</button>
				}
			>
				<p className="px-2 py-1.5 text-meta text-text-1">
					{away}. Its pages show only there.
				</p>
			</KitPopover>
		);
	return (
		<Hint label={`${words}. Show it.`}>
			<button
				type="button"
				aria-label={`Show browser: ${words.toLowerCase()}`}
				className={cn(BUTTON, "px-2")}
				onClick={() => {
					if (data.agentTab) pickBrowserTab(host, threadId, data.agentTab);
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
