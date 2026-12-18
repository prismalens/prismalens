// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	ArrowLeft,
	ArrowRight,
	ExternalLink,
	Globe,
	RotateCw,
} from "lucide-react";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { Loading } from "@/components/shared/State";
import { HostBrowserPane } from "@/components/thread/panel/HostBrowserPane";
import { Button } from "@/components/ui/button";
import { useBrowserStatus } from "@/lib/api/hooks/use-browser-orpc";
import {
	type DesktopBrowser,
	type DesktopBrowserState,
	desktopBridge,
	LEAVE_HINT,
} from "@/lib/desktop";
import type { RunLink } from "@/lib/run-links";

/** The thread's browser: the host's, or the desktop's own view when the host has no engine. */
export function ThreadBrowser({ threadId }: { threadId: string }) {
	const status = useBrowserStatus(threadId);
	if (desktopBridge()?.browser) {
		// A switch from the host to the desktop would discard an address typed during lookup.
		if (status.isPending) return <Loading rows={1} />;
		if (status.data?.engine === "missing") return <BrowserTab links={[]} />;
	}
	return <HostBrowserPane threadId={threadId} />;
}

export function BrowserTab({
	links,
	runId,
}: {
	links: RunLink[];
	runId?: string;
}) {
	const desktop = desktopBridge();
	const browser = desktop?.browser;
	if (desktop && !browser && runId) return <HostBrowserPane threadId={runId} />;
	return browser ? (
		<DesktopBrowserView browser={browser} links={links} />
	) : (
		<div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-3 pt-3 pb-5">
			<p className="font-semibold text-text-1">Pages open in your browser</p>
			<p className="text-text-2">
				The built-in browser is part of the desktop app. Here, each link opens
				in a new tab.
			</p>
			<LinkList
				links={links}
				action={(l) => (
					<a
						href={l.url}
						target="_blank"
						rel="noreferrer noopener"
						className="inline-flex h-7 items-center gap-1.5 rounded-control bg-surface-3 px-2.5 text-meta text-text-1 hover:bg-surface-4"
						aria-label={`Open ${l.label} in a new tab`}
					>
						<ExternalLink className="size-3.5" aria-hidden />
						New tab
					</a>
				)}
			/>
		</div>
	);
}

function LinkList({
	links,
	action,
}: {
	links: RunLink[];
	action: (l: RunLink) => React.ReactNode;
}) {
	if (links.length === 0)
		return (
			<p className="text-text-2" data-testid="browser-no-links">
				This run's alerts and report link no pages.
			</p>
		);
	return (
		<ul
			aria-label="Pages this run links"
			className="m-0 list-none rounded-surface bg-surface-2 p-1"
			data-testid="browser-links"
		>
			{links.map((l) => (
				<li
					key={l.url}
					className="flex items-center gap-2.5 rounded-control px-2.5 py-2"
				>
					<Globe className="size-4 shrink-0 text-text-3" aria-hidden />
					<span className="flex min-w-0 flex-1 flex-col">
						<span className="truncate text-text-1">{l.label}</span>
						<span className="truncate text-meta text-text-3">{l.url}</span>
					</span>
					{action(l)}
				</li>
			))}
		</ul>
	);
}

function DesktopBrowserView({
	browser,
	links,
}: {
	browser: DesktopBrowser;
	links: RunLink[];
}) {
	const [state, setState] = useState<DesktopBrowserState | null>(null);
	// The address shows where the view is; a refused address is named in the note instead (#977 OBJ-007).
	const [address, setAddress] = useState("");
	const bar = useRef<HTMLInputElement>(null);
	const page = state?.url && state.url !== "about:blank" ? state.url : null;

	const editing = useRef(false);
	useEffect(() => {
		const off = browser.onState((s) => {
			setState(s);
			if (editing.current) return;
			setAddress(s && s.url !== "about:blank" ? s.url : "");
		});
		browser.go("state");
		return off;
	}, [browser]);

	useEffect(() => browser.onLeave(() => bar.current?.focus()), [browser]);
	const submit = (e: FormEvent) => {
		e.preventDefault();
		editing.current = false;
		if (address.trim()) browser.open(address.trim());
	};

	return (
		<div className="flex min-h-0 flex-1 flex-col" data-testid="browser-tab">
			<form
				onSubmit={submit}
				className="flex shrink-0 items-center gap-1 px-2 pt-2 pb-1"
				aria-label="Address"
			>
				<Button
					type="button"
					variant="text"
					size="icon"
					aria-label="Back"
					disabled={!state?.canGoBack}
					onClick={() => browser.go("back")}
				>
					<ArrowLeft className="size-4" />
				</Button>
				<Button
					type="button"
					variant="text"
					size="icon"
					aria-label="Forward"
					disabled={!state?.canGoForward}
					onClick={() => browser.go("forward")}
				>
					<ArrowRight className="size-4" />
				</Button>
				<Button
					type="button"
					variant="text"
					size="icon"
					aria-label="Reload"
					disabled={!page}
					onClick={() => browser.go("reload")}
				>
					<RotateCw className="size-4" />
				</Button>
				<input
					ref={bar}
					value={address}
					onChange={(e) => {
						editing.current = true;
						setAddress(e.target.value);
					}}
					onBlur={() => {
						editing.current = false;
					}}
					aria-label="Address"
					placeholder="Address"
					spellCheck={false}
					className="h-7 min-w-0 flex-1 rounded-control bg-surface-2 px-2.5 font-mono text-mono text-text-1 outline-none focus-visible:shadow-[0_0_0_2px_var(--accent)]"
					data-testid="browser-address"
				/>
				<Button
					type="button"
					variant="text"
					size="icon"
					aria-label="Open in your browser"
					disabled={!page}
					onClick={() => browser.go("external")}
				>
					<ExternalLink className="size-4" />
				</Button>
			</form>
			<p className="grid shrink-0 px-3 pb-1.5 text-meta text-text-3">
				<span
					className="col-start-1 row-start-1"
					style={{ visibility: state?.focused ? "hidden" : undefined }}
				>
					{state?.refused ? (
						`Not opened: ${state.refused}. PrismaLens opens only http and https pages here.`
					) : state?.login ? (
						"This page asks for a browser login, which this panel does not answer. Open it in your browser."
					) : state?.temporary ? (
						<>
							{state.temporary === "locked"
								? "Profile in use elsewhere."
								: "Browser profile unavailable."}{" "}
							<span>Sign-ins here won't be kept after you quit.</span>
						</>
					) : (
						"Separate from PrismaLens. Sign-ins are kept on this computer."
					)}
				</span>
				{state?.focused && (
					<span className="col-start-1 row-start-1">{LEAVE_HINT}</span>
				)}
			</p>
			{state?.popup && (
				<p
					className="flex shrink-0 items-center gap-2 px-3 pb-1.5 text-meta text-text-2"
					data-testid="browser-popup"
				>
					<span className="min-w-0 flex-1 truncate">
						Blocked a new window: {state.popup}
					</span>
					<Button
						type="button"
						variant="secondary"
						size="sm"
						onClick={() => state.popup && browser.open(state.popup)}
					>
						Open here
					</Button>
				</p>
			)}
			{page ? (
				<div
					style={{ anchorName: "--browser-slot" }}
					className="mx-2 mb-2 min-h-0 flex-1 rounded-surface bg-surface-2"
					data-testid="browser-slot"
				/>
			) : (
				<div className="min-h-0 flex-1 overflow-y-auto px-3 pb-5">
					<LinkList
						links={links}
						action={(l) => (
							<Button
								type="button"
								variant="secondary"
								size="sm"
								onClick={() => browser.open(l.url)}
							>
								Open here
							</Button>
						)}
					/>
				</div>
			)}
		</div>
	);
}
