// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	BrowserInput,
	BrowserOwner,
	BrowserStreamEvent,
	BrowserTab,
} from "@prismalens/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { client, orpc } from "../orpc-client";

/** The engine and this thread's tabs in the host browser (#1061); refreshed while the pane shows. */
export function useBrowserStatus(threadId: string) {
	return useQuery({
		...orpc.browser.status.queryOptions({ input: { id: threadId } }),
		refetchInterval: 3_000,
	});
}

export interface BrowserView {
	frame: { data: string; width: number; height: number } | null;
	tab: BrowserTab | null;
	flash: { x: number; y: number; width: number; height: number } | null;
	closed: boolean;
}

/** One tab's live frames and state; the server streams only while this is mounted. */
export function useBrowserStream(
	threadId: string,
	tabId: string | null,
): BrowserView {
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
					{ id: threadId, tab: tabId },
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
	}, [threadId, tabId, queryClient]);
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
	const queryClient = useQueryClient();
	const refresh = () =>
		queryClient.invalidateQueries({ queryKey: orpc.browser.status.key() });
	// One input at a time, so typing reaches the page in order; text typed while one is
	// in flight goes as one request, so a fast typist doesn't wait a round trip per key.
	const queue = useRef<{ tab: string; input: BrowserInput }[]>([]);
	const open = useMutation({
		mutationFn: (url: string) => client.browser.open({ id: threadId, url }),
		onSuccess: refresh,
	});
	const navigate = useMutation({
		mutationFn: (v: { tab: string; to: string }) =>
			client.browser.navigate({ id: threadId, ...v }),
		onSuccess: refresh,
	});
	const control = useMutation({
		mutationFn: (v: { tab: string; to: BrowserOwner }) => {
			// Input still waiting when the user hands back would take the tab straight back.
			if (v.to === "agent")
				queue.current = queue.current.filter((q) => q.tab !== v.tab);
			return client.browser.control({ id: threadId, ...v });
		},
		onSuccess: refresh,
	});
	const close = useMutation({
		mutationFn: (tab: string) => client.browser.close({ id: threadId, tab }),
		onSuccess: refresh,
	});
	const busy = useRef(false);
	const pump = async () => {
		if (busy.current) return;
		busy.current = true;
		for (let next = queue.current.shift(); next; next = queue.current.shift()) {
			let timer: ReturnType<typeof setTimeout> | undefined;
			// A page that never answers must not hold every later key behind it.
			await Promise.race([
				client.browser
					.input({ id: threadId, tab: next.tab, input: next.input })
					.catch(() => {}),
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
		void client.browser.resize({ id: threadId, tab, ...size }).catch(() => {});
	return { open, navigate, control, close, input, resize };
}

/** Agent → "Agents can use the browser"; on by default (#1061). */
export function useBrowserSettings() {
	return useQuery(orpc.browser.getSettings.queryOptions({ input: {} }));
}

export function useUpdateBrowserSettings() {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: (agentBrowser: boolean) =>
			client.browser.setSettings({ agentBrowser }),
		onSuccess: (saved) => {
			queryClient.setQueryData(
				orpc.browser.getSettings.queryKey({ input: {} }),
				saved,
			);
			void queryClient.invalidateQueries({
				queryKey: orpc.browser.status.key(),
			});
		},
	});
}
