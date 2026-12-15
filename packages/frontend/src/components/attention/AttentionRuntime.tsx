// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The app's attention loop (#1101 categories 3 and 4), mounted once while signed in:
 * holds this device's foreground lease, keeps the needs-you count for the tab title
 * and the badge, and turns each new event into a toast, a notification or a sound.
 */
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { useCallback, useEffect, useRef } from "react";

import { useThreadListModel } from "@/components/shell/ThreadList";
import { client, orpc } from "@/lib/api/orpc-client";
import {
	setAttentionToasts,
	useAttentionToastOwner,
} from "@/lib/attention/attention-toasts";
import { setNeedsCount, useNeedsCount } from "@/lib/attention/needs-count";
import { playNeedsYou } from "@/lib/attention/sound";
import {
	useNotifyPrefs,
	useTabFocused,
	useUnreadAttention,
} from "@/lib/attention/use-attention";
import { randomId } from "@/lib/random-id";

/** Renewed well inside the server's 60 s lease. */
const RENEW_MS = 25_000;

const THREAD_PATH = /^\/threads\/([0-9a-f-]{36})(?:\/|$)/i;

const ID = /^[0-9a-f-]{36}$/i;

/** The thread open on screen: its own page, or an incident's conversation with it (#1101 cat 4). */
export function threadOnScreen(
	pathname: string,
	search?: { thread?: unknown },
): string | null {
	const own = THREAD_PATH.exec(pathname)?.[1];
	if (own) return own;
	const inv = search?.thread;
	return /^\/incidents\/[^/]+\/conversation\/?$/.test(pathname) &&
		typeof inv === "string" &&
		ID.test(inv)
		? inv
		: null;
}

function focusMain() {
	const main = document.querySelector("main");
	if (!main || document.activeElement === main) return;
	main.tabIndex = -1;
	main.focus({ preventScroll: true });
	const restore = () => main.removeAttribute("tabindex");
	if (document.activeElement === main)
		main.addEventListener("blur", restore, { once: true });
	else restore();
}

function permission(): NotificationPermission | "unsupported" {
	return typeof Notification === "undefined"
		? "unsupported"
		: Notification.permission;
}

function usePresence(threadId: string | null) {
	const visible = useTabFocused();
	const queryClient = useQueryClient();
	useEffect(() => {
		if (!visible) {
			void client.attention
				.presence({ threadId: null, visible: false })
				.catch(() => {});
			return;
		}
		const hold = () =>
			client.attention.presence({ threadId, visible: true }).catch(() => {});
		// The first lease is what starts a new away; Home's baseline is read again after it,
		// so every device shows the same "Since" (#1101 cat 3 item 1).
		void hold().then(() =>
			queryClient.invalidateQueries({ queryKey: orpc.attention.away.key() }),
		);
		const t = setInterval(hold, RENEW_MS);
		return () => clearInterval(t);
	}, [visible, threadId, queryClient]);
	useEffect(() => {
		const drop = () =>
			void client.attention
				.presence({ threadId: null, visible: false })
				.catch(() => {});
		window.addEventListener("pagehide", drop);
		return () => window.removeEventListener("pagehide", drop);
	}, []);
}

/** The list's own Needs-you count, so the tab title, the badge and the list agree (#1101 cat 1). */
function useNeedsYouCount() {
	const n = useThreadListModel().model.needsCount;
	useEffect(() => setNeedsCount(n), [n]);
	return n;
}

/** The app badge where the browser has one (installed apps, some desktops). */
function useBadge(n: number) {
	useEffect(() => {
		const nav = navigator as Navigator & {
			setAppBadge?: (n?: number) => Promise<void>;
			clearAppBadge?: () => Promise<void>;
		};
		if (!nav.setAppBadge) return;
		void (n > 0 ? nav.setAppBadge(n) : nav.clearAppBadge?.())?.catch(() => {});
	}, [n]);
}

export function AttentionRuntime() {
	const viewing = useRouterState({
		select: (s) =>
			threadOnScreen(
				s.location.pathname,
				s.location.search as { thread?: unknown },
			),
	});

	const needs = useNeedsYouCount();
	useBadge(needs);
	const titled = useNeedsCount();
	// A page that sets no title still carries the count.
	useEffect(() => {
		if (!/^\(\d+\) /.test(document.title) && titled > 0)
			document.title = `(${titled}) ${document.title}`;
	}, [titled]);

	const prefs = useNotifyPrefs();
	const focused = useTabFocused();
	// Only unread events notify, so the shell's shared unread query is the feed (#1130).
	const events = useUnreadAttention();
	const navigate = useNavigate();
	const sender = useRef<string>("");
	const native = useRef<{
		notification: Notification;
		id: string;
		threadId: string | null;
	} | null>(null);
	const reset = useRef(true);

	const open = useCallback(
		(threadId: string, eventId: string) => {
			const trigger = document.activeElement;
			if (threadId)
				void client.attention.markRead({ ids: [eventId] }).catch(() => {});
			const arriving = threadId
				? navigate({ to: "/threads/$id", params: { id: threadId } })
				: navigate({ to: "/" });
			void arriving.then(() => {
				if (
					document.activeElement === trigger ||
					document.activeElement === document.body
				)
					focusMain();
			});
		},
		[navigate],
	);
	const raise = useAttentionToastOwner(open);

	const deliver = useCallback(async () => {
		if (!sender.current) return;
		const id = sender.current;
		try {
			const {
				notice,
				active,
				body,
				target: current,
			} = await client.attention.delivery({
				id,
				focused,
				viewing,
				shell: false,
				native: permission() === "granted",
				reset: reset.current,
			});
			if (sender.current !== id) return;
			reset.current = false;
			if (notice?.channel === "native" && notice.interrupt && !body) {
				native.current?.notification.close();
				native.current = null;
			}
			if (native.current && current && active.includes(current.eventId)) {
				native.current.id = current.eventId;
				native.current.threadId = current.threadId;
			} else if (native.current && !active.includes(native.current.id)) {
				native.current.notification.close();
				native.current = null;
			}
			setAttentionToasts((all) => all.filter((t) => active.includes(t.id)));
			if (!notice) return;
			const { eventId, threadId, kind, sound, interrupt } = notice;
			if (notice.channel === "app") {
				if (document.hidden || !document.hasFocus()) return;
				raise(eventId, () => [
					{
						id: eventId,
						threadId: threadId ?? "",
						title: body,
						body: threadId ? "Open thread" : "Open Home",
						tone:
							kind === "failed" || kind === "blocked"
								? "destructive"
								: "neutral",
						urgency: 0,
					},
				]);
				return;
			}
			if (sound) playNeedsYou();
			if (!body || permission() !== "granted") return;
			// A matching tag replaces silently. Do not reopen a dismissed group.
			const prior = interrupt ? null : native.current;
			if (!interrupt && !prior) return;
			const notification = new Notification("PrismaLens", {
				body,
				silent: true,
				tag: "thread-updates",
				icon: "/favicon.svg",
			});
			const target = prior ?? { notification, id: eventId, threadId };
			Object.assign(target, { notification, id: eventId, threadId });
			native.current = target;
			notification.onclose = () => {
				if (native.current?.notification === notification)
					native.current = null;
			};
			notification.onclick = () => {
				if (native.current !== target) return;
				window.focus();
				open(target.threadId ?? "", target.id);
				target.notification.close();
			};
		} catch {
			// Keep the last successful baseline through a transient outage.
		}
	}, [focused, viewing, raise, open]);
	const latest = useRef(deliver);
	const running = useRef(false);
	const pending = useRef(false);
	const sync = useCallback(async () => {
		if (running.current) {
			pending.current = true;
			return;
		}
		running.current = true;
		try {
			do {
				pending.current = false;
				await latest.current();
			} while (pending.current);
		} finally {
			running.current = false;
		}
	}, []);
	usePresence(viewing);
	useEffect(() => {
		const id = randomId();
		sender.current = id;
		const leave = () => {
			if (!sender.current) return;
			sender.current = "";
			reset.current = true;
			native.current?.notification.close();
			native.current = null;
			void fetch("/api/attention/delivery", {
				method: "POST",
				headers: { "content-type": "application/json" },
				credentials: "include",
				keepalive: true,
				body: JSON.stringify({
					id,
					focused: false,
					viewing: null,
					shell: false,
					leave: true,
				}),
			}).catch(() => {});
		};
		const restore = (event: PageTransitionEvent) => {
			if (event.persisted) {
				sender.current = id;
				void sync();
			}
		};
		// Background senders must outlive a vanished shell's lease even on an idle feed.
		const timer = setInterval(sync, RENEW_MS);
		window.addEventListener("pageshow", restore);
		window.addEventListener("pagehide", leave);
		return () => {
			clearInterval(timer);
			window.removeEventListener("pageshow", restore);
			window.removeEventListener("pagehide", leave);
			leave();
		};
	}, [sync]);
	useEffect(() => {
		latest.current = deliver;
		if (events.data) void sync();
	}, [events.data, prefs, deliver, sync]);
	return null;
}
