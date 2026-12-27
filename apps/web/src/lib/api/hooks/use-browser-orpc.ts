// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	BrowserInput,
	BrowserOwner,
	BrowserSettingsChange,
	BrowserStreamEvent,
	BrowserTab,
} from "@prismalens/wire";
import {
	type QueryClient,
	useMutation,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { failedWith, resolved } from "@/lib/feedback";
import { useHost } from "@/lib/host/session";
import { ownError } from "@/lib/save-errors";
import { useLiveRefreshInterval } from "../live-refresh";
import { orpc } from "../orpc-client";

/**
 * The engine and this thread's tabs in the host browser (#1061), polled while the pane shows.
 * `live`: the change stream refreshes it, or a slow poll while that is down, for a mark that stays mounted.
 */
export function useBrowserStatus(
	threadId: string,
	{ live = false }: { live?: boolean } = {},
) {
	const { orpc } = useHost();
	const liveInterval = useLiveRefreshInterval();
	return useQuery({
		...orpc.browser.status.queryOptions({ input: { id: threadId } }),
		refetchInterval: live ? liveInterval : 3_000,
	});
}

export interface BrowserView {
	frame: { data: string; width: number; height: number } | null;
	tab: BrowserTab | null;
	flash: { x: number; y: number; width: number; height: number } | null;
	closed: boolean;
}

/** One tab's live state, and its frames unless this window holds the page; streamed only while mounted. */
export function useBrowserStream(
	threadId: string,
	tabId: string | null,
	frames = true,
): BrowserView {
	const { client, orpc } = useHost();
	const queryClient = useQueryClient();
	const [view, setView] = useState<BrowserView>({
		frame: null,
		tab: null,
		flash: null,
		closed: false,
	});
	useEffect(() => {
		setView({ frame: null, tab: null, flash: null, closed: false });
		if (!tabId) return;
		const controller = new AbortController();
		let flashTimer: ReturnType<typeof setTimeout> | undefined;
		void (async () => {
			try {
				const stream = await client.browser.stream(
					{ id: threadId, tab: tabId, frames },
					{ signal: controller.signal },
				);
				for await (const e of stream as AsyncIterable<BrowserStreamEvent>) {
					if (e.kind === "frame") setView((v) => ({ ...v, frame: e }));
					else if (e.kind === "tab") {
						setView((v) => ({ ...v, tab: e.tab }));
						void queryClient.invalidateQueries({
							queryKey: orpc.browser.status.key(),
						});
					} else if (e.kind === "flash") {
						clearTimeout(flashTimer);
						setView((v) => ({ ...v, flash: e.box }));
						flashTimer = setTimeout(
							() => setView((v) => ({ ...v, flash: null })),
							1_000,
						);
					} else {
						setView((v) => ({ ...v, closed: true }));
						void queryClient.invalidateQueries({
							queryKey: orpc.browser.status.key(),
						});
					}
				}
			} catch {
				// Closed, refused or aborted: the status query shows what is left.
			}
		})();
		return () => {
			controller.abort();
			clearTimeout(flashTimer);
		};
	}, [threadId, tabId, frames, queryClient]);
	return view;
}

/** The most text one input carries (`BrowserInputSchema`). */
export const BROWSER_TEXT_MAX = 2_000;

/** How long one input may go unanswered before the next one is sent. */
const BROWSER_INPUT_GIVE_UP_MS = 5_000;

/** The most one scroll moves on either axis (`BrowserInputSchema`). */
const BROWSER_WHEEL_MAX = 10_000;

/** Two queued inputs as one request: text joins, scrolls at one point add up, each within its limit. */
function merge(a: BrowserInput, b: BrowserInput): BrowserInput | null {
	if (a.kind === "text" && b.kind === "text")
		return a.text.length + b.text.length <= BROWSER_TEXT_MAX
			? { kind: "text", text: a.text + b.text }
			: null;
	if (a.kind !== "wheel" || b.kind !== "wheel") return null;
	if (a.x !== b.x || a.y !== b.y) return null;
	const dx = a.dx + b.dx;
	const dy = a.dy + b.dy;
	const within = (n: number) => Math.abs(n) <= BROWSER_WHEEL_MAX;
	return within(dx) && within(dy) ? { ...b, dx, dy } : null;
}

export function useBrowserActions(threadId: string) {
	const { client, orpc } = useHost();
	const queryClient = useQueryClient();
	const refresh = () =>
		queryClient.invalidateQueries({ queryKey: orpc.browser.status.key() });
	// One input at a time, so typing reaches the page in order; text typed while one is
	// in flight goes as one request, so a fast typist doesn't wait a round trip per key.
	const queue = useRef<{ tab: string; input: BrowserInput }[]>([]);
	/** Says a refusal; the same action succeeding clears it. */
	const says = <V>(what: string, of: (v: V) => string = () => "new") => {
		const key = (v: V) => `browser:${threadId}:${of(v)}:${what}`;
		return {
			onSuccess: (_: unknown, v: V) => {
				resolved(key(v));
				return refresh();
			},
			onError: (e: unknown, v: V) => failedWith(e, { key: key(v), what }),
		};
	};
	const itsTab = (v: { tab: string }) => v.tab;
	// Another address replaces the one that failed; Back, Forward and Reload don't.
	const itsMove = ({ tab, to }: { tab: string; to: string }) =>
		`${tab}:${["back", "forward", "reload"].includes(to) ? to : "address"}`;
	const open = useMutation({
		meta: { ownError: "Its own toast names what failed" },
		mutationFn: (url: string) => client.browser.open({ id: threadId, url }),
		...says("Could not open the page"),
	});
	const navigate = useMutation({
		meta: { ownError: "Its own toast names what failed" },
		mutationFn: (v: { tab: string; to: string }) =>
			client.browser.navigate({ id: threadId, ...v }),
		...says("Could not open the page", itsMove),
	});
	const control = useMutation({
		meta: { ownError: "Its own toast names what failed" },
		mutationFn: (v: { tab: string; to: BrowserOwner }) => {
			// Input still waiting when the user hands back would take the tab straight back.
			if (v.to === "agent")
				queue.current = queue.current.filter((q) => q.tab !== v.tab);
			return client.browser.control({ id: threadId, ...v });
		},
		...says("Could not change who has control", itsTab),
	});
	const close = useMutation({
		meta: { ownError: "Its own toast names what failed" },
		mutationFn: (tab: string) => client.browser.close({ id: threadId, tab }),
		...says("Could not close the tab", (tab: string) => tab),
	});
	const busy = useRef(false);
	const pump = async () => {
		if (busy.current) return;
		busy.current = true;
		for (let next = queue.current.shift(); next; next = queue.current.shift()) {
			let timer: ReturnType<typeof setTimeout> | undefined;
			// A page that never answers must not hold every later key behind it.
			await Promise.race([
				ownError(
					"Quiet: a missed key shows on the page itself",
					client.browser.input({
						id: threadId,
						tab: next.tab,
						input: next.input,
					}),
				).catch(() => {}),
				new Promise<void>((done) => {
					timer = setTimeout(done, BROWSER_INPUT_GIVE_UP_MS);
				}),
			]);
			clearTimeout(timer);
		}
		busy.current = false;
	};
	const input = (tab: string, i: BrowserInput) => {
		const last = queue.current.at(-1);
		const merged = last?.tab === tab ? merge(last.input, i) : null;
		if (last && merged) last.input = merged;
		else queue.current.push({ tab, input: i });
		void pump();
	};
	const resize = (tab: string, size: { width: number; height: number }) =>
		void ownError(
			"Quiet: the next resize sends it again",
			client.browser.resize({ id: threadId, tab, ...size }),
		).catch(() => {});
	return { open, navigate, control, close, input, resize };
}

/** Settings, Browser: who may use it and where links open (#1061). */
export function useBrowserSettings(enabled = true) {
	const { orpc } = useHost();
	return useQuery({
		...orpc.browser.getSettings.queryOptions({ input: {} }),
		enabled,
	});
}

/** Which links a click sends to the thread's browser; the thread's mark keeps the setting read. */
export function browserLinks(queryClient?: QueryClient): "all" | true {
	const saved = queryClient?.getQueryData(
		orpc.browser.getSettings.queryKey({ input: {} }),
	);
	return saved?.links === "thread" ? "all" : true;
}

/** Saving one setting says nothing about another's failure. */
const settingKey = (change: BrowserSettingsChange) =>
	`browser:setting:${Object.keys(change).sort().join()}`;

export function useUpdateBrowserSettings() {
	const { client, orpc } = useHost();
	const queryClient = useQueryClient();
	return useMutation({
		meta: { ownError: "Its own toast names what failed" },
		mutationFn: (change: BrowserSettingsChange) =>
			client.browser.setSettings(change),
		onSuccess: (saved, change) => {
			resolved(settingKey(change));
			queryClient.setQueryData(
				orpc.browser.getSettings.queryKey({ input: {} }),
				saved,
			);
			void queryClient.invalidateQueries({
				queryKey: orpc.browser.status.key(),
			});
		},
		onError: (e, change) =>
			failedWith(e, {
				key: settingKey(change),
				what: "Could not save the setting",
			}),
	});
}

/** Signs every site out of the app's browsers; the answer names the ones it cleared. */
export function useClearBrowser() {
	const { client, orpc } = useHost();
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: () => client.browser.clear({}),
		// Clearing has its own toast; the page's "Saved" is for settings.
		meta: { notASave: true, ownError: "The Clear dialog shows it" },
		onSuccess: () =>
			queryClient.invalidateQueries({ queryKey: orpc.browser.status.key() }),
	});
}
