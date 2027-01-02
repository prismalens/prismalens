// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

"use no memo"; // Action state is read from outside React: compiled, a running control can stay idle or disabled.

import { Check } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Surface } from "@/components/kit/Surface";
import { Hint } from "@/components/shared/Hint";
import { messageCtx } from "@/components/thread/message.actions";
import { surfaceEntries } from "@/lib/actions/registry";

const ICON_BTN =
	"flex size-6 max-sm:size-11 items-center justify-center rounded-control text-text-3 outline-none hover:bg-surface-3 hover:text-text-1 focus-visible:ring-2 focus-visible:ring-accent";

/**
 * The quiet row after an agent response (sheet §2, §9.2): always visible,
 * Copy and Fork as icons; Copy as text is in the right-click menu. The copy clicked turns into a tick for 1.5 s; a blocked
 * clipboard toasts, as `shared/CopyButton` does.
 */
export function ResponseActions({
	text,
	onFork,
}: {
	text: string;
	/** Absent when the thread cannot fork (no session to carry). */
	onFork?: () => void;
}) {
	const [copied, setCopied] = useState<string | null>(null);
	const clicked = useRef<string | null>(null);
	useEffect(() => {
		if (!copied) return;
		const t = setTimeout(() => setCopied(null), 1500);
		return () => clearTimeout(t);
	}, [copied]);
	const ctx = messageCtx(text, onFork, () => setCopied(clicked.current));
	const entries = surfaceEntries("message", "more", ctx);
	// Its own Surface: Shift+F10 and the Menu key on a focused icon open the message's menu.
	return (
		<Surface id="message" ctx={ctx}>
			<div
				className="flex items-center gap-0.5 max-sm:gap-1"
				data-testid="response-actions"
			>
				{entries.map((e) => {
					if ("separator" in e) return null;
					const done = e.id === copied;
					const Icon = done ? Check : e.icon;
					return (
						<Hint key={e.id} label={done ? "Copied" : e.label}>
							<button
								type="button"
								aria-label={e.label}
								className={ICON_BTN}
								data-testid={`response-${e.id}`}
								onClick={() => {
									clicked.current = e.id;
									e.onSelect();
								}}
							>
								{Icon && <Icon className="size-3.5" />}
							</button>
						</Hint>
					);
				})}
			</div>
		</Surface>
	);
}
