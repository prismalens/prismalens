// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Design experiment: one place for "done, with Undo" about the list: the sidebar's foot, as Settle uses.
import { useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import { toast } from "@/hooks/use-toast";

interface Notice { title: string; undo: () => void; testId: string }
let shown: Notice | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
const heard = new Set<() => void>();
const set = (n: Notice | null) => {
	clearTimeout(timer);
	shown = n;
	if (n) timer = setTimeout(() => set(null), 8_000);
	for (const f of heard) f();
};

/** Says what happened to the list. Without the list on screen it is a toast. */
export function listNotice(title: string, undo: () => void, testId: string) {
	const list = document.querySelector("[data-testid=f2-list]");
	if (list && list.getClientRects().length > 0) return set({ title, undo, testId });
	const t = toast({ title, action: (<Button size="sm" variant="secondary" data-testid={testId} onClick={() => { undo(); t.dismiss(); }}>Undo</Button>) as never });
}

export function ListNotice() {
	const n = useSyncExternalStore((f) => { heard.add(f); return () => heard.delete(f); }, () => shown, () => null);
	if (!n) return null;
	return (
		<div className="-mx-2 -bottom-2 -mb-2 pointer-events-auto sticky z-30 order-last flex h-12 items-center border-hairline border-t bg-sidebar px-2">
			<div role="status" className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-control bg-surface-2 px-2.5 text-meta text-text-2" data-testid="list-notice">
				<span className="min-w-0 truncate" title={n.title}>{n.title}</span>
				<button type="button" onClick={() => { set(null); n.undo(); }} className="ml-auto shrink-0 rounded-control px-1.5 font-medium text-text-1 hover:bg-surface-3" data-testid={n.testId}>Undo</button>
			</div>
		</div>
	);
}

/** Puts focus on a row or heading once it is drawn, unless the person has gone elsewhere since. */
export function landOn(selector: string) {
	const from = document.activeElement;
	let tries = 0;
	const land = () => {
		const el = [...document.querySelectorAll<HTMLElement>(selector)].find((x) => x.getClientRects().length > 0);
		const now = document.activeElement;
		if (now && now !== document.body && now !== from && now !== el && now.isConnected && tries > 12) return;
		if (el && now !== el) { el.focus({ preventScroll: true }); el.scrollIntoView({ block: "nearest" }); }
		if (++tries < 16) setTimeout(land, 60);
	};
	setTimeout(land, 60);
}
export const rowAt = (id: string) => `[data-f2="${CSS.escape(id)}"] [data-list-row]`;
export const headAt = (id: string) => `[data-group="${CSS.escape(id)}"] button`;
