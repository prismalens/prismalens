// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { DEFAULT_NOTIFY_PREFS, type PendingAsk } from "@prismalens/wire";
import { NotifyChoicesView } from "@/components/settings/NotifyChoices";
import { NeedsList } from "@/components/shell/NeedsList";
import type { RowAskEntry } from "@/components/shell/RowAsk";
import {
	type AutoDecision,
	DecidedList,
} from "@/components/thread/composer/AskDock";
import { unseenLabel } from "@/components/thread/unseen.surface";
import { UnseenDivider } from "@/components/thread/WindowedTranscript";
import { TOAST, TOAST_TEXT, TOAST_TITLE } from "@/components/ui/toast-look";
import type { PermissionState } from "@/lib/attention/permission";
import type { GallerySection } from "./gallery";
import { LIST_FIXTURE } from "./gallery.list";

const PERMISSIONS: { id: string; title: string; p: PermissionState }[] = [
	{
		id: "notify-default",
		title: "Notifications, browser permission: default",
		p: "default",
	},
	{
		id: "notify-granted",
		title: "Notifications, browser permission: granted",
		p: "granted",
	},
	{
		id: "notify-denied",
		title: "Notifications, browser permission: denied",
		p: "denied",
	},
	{
		id: "notify-insecure",
		title: "Notifications, browser permission: insecure",
		p: "insecure",
	},
	{
		id: "notify-unsupported",
		title: "Notifications, browser permission: unsupported",
		p: "unsupported",
	},
];

const noop = () => {};

const EXAMPLE_TOASTS = [
	{
		type: "info",
		title: "Needs you: Restart the checkout pods",
		text: "Run kubectl",
	},
	{
		type: "success",
		title: "High · Finished: Checkout 502s after deploy",
		text: "Likely cause: v2.14.1 cut the checkout DB pool from 50 to 5.",
	},
];

const DECIDED: AutoDecision[] = [
	{
		key: "d1",
		at: "2026-11-12T10:42:00Z",
		title: "pnpm test --filter api",
		toolKind: "execute",
		outcome: "approved",
		why: "mode",
	},
	{
		key: "d2",
		at: "2026-11-12T10:41:00Z",
		title: "Switch to plan mode",
		toolKind: "switch_mode",
		outcome: "blocked",
		why: "mode-kept",
	},
	{
		key: "d3",
		at: "2026-11-12T10:39:00Z",
		title: "Edit src/pool.ts",
		toolKind: "edit",
		outcome: "approved",
		why: "mode",
	},
	{
		key: "d4",
		at: "2026-11-12T10:37:00Z",
		title: "curl -s https://status.example.com",
		toolKind: "fetch",
		outcome: "approved",
		why: "mode",
	},
];

export const attentionGallery: GallerySection[] = [
	{
		id: "composer-decided",
		title: "Decided for you: folded, then open",
		render: () => (
			<div className="grid max-w-[760px] gap-3">
				<DecidedList decided={DECIDED} />
				<DecidedList decided={DECIDED} open />
			</div>
		),
	},
	{
		id: "home-needs-fixes",
		title: "The Needs you badge's list by urgency, in the sidebar's own rows",
		render: () => {
			// One row per status and cause; the fix is in the card a row opens.
			const seen = new Set<string>();
			const one = LIST_FIXTURE.model.needs.filter((n) => {
				const key = `${n.info.status}:${n.info.mode ?? n.thread.limit?.mode ?? ""}`;
				if (seen.has(key)) return false;
				seen.add(key);
				return true;
			});
			return (
				<div
					className="flex max-w-[680px] flex-col gap-3"
					data-testid="gallery-home-needs-fixes"
				>
					<NeedsList
						needs={one}
						asks={LIST_FIXTURE.asks}
						now={LIST_FIXTURE.now}
					/>
				</div>
			);
		},
	},
	{
		id: "unseen-divider",
		title: "A thread opened at its first unseen event",
		render: () => (
			<div
				className="flex max-w-[640px] flex-col gap-3 text-body"
				data-testid="gallery-unseen-divider"
			>
				<p className="text-text-2">Starting with the call sites in billing.</p>
				<UnseenDivider label={unseenLabel(2, "20:41")} />
				<p>Moved 14 call sites to the new helper.</p>
				<p>Done: retries now back off with jitter, and all 212 tests pass.</p>
			</div>
		),
	},
	{
		id: "attention-toast",
		title: "A toast for another thread's event",
		render: () => (
			<div className="relative h-56 max-w-full overflow-hidden [contain:paint]">
				{/* The look alone: the app's own region holds F8 and draws over every page. */}
				<section aria-label="Example toasts">
					<ul
						className="absolute right-0 bottom-0 flex w-[420px] max-w-full flex-col gap-2 p-4"
						data-testid="gallery-attention-toast"
					>
						{EXAMPLE_TOASTS.map((t) => (
							<li key={t.title} className={TOAST} data-type={t.type}>
								<div className="flex min-w-0 flex-col">
									<div className={TOAST_TITLE}>{t.title}</div>
									<div className={TOAST_TEXT}>{t.text}</div>
								</div>
							</li>
						))}
					</ul>
				</section>
			</div>
		),
	},
	...PERMISSIONS.map(({ p, ...stage }) => ({
		...stage,
		render: () => (
			<div className="max-w-[720px]" data-testid={`gallery-notify-${p}`}>
				<NotifyChoicesView
					prefs={DEFAULT_NOTIFY_PREFS}
					onChange={noop}
					permission={p}
					onAllow={noop}
				/>
			</div>
		),
	})),
];
