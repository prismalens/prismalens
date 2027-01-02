// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

"use no memo"; // Action state is read from outside React: compiled, a running control can stay idle or disabled.

import { useNeedsCtx } from "@/components/home/use-needs-ctx";
import type { ActionId } from "@/lib/actions/actions";
import { entryOf } from "@/lib/actions/registry";
import type { ListNode } from "@/lib/thread-list";

/** What puts a stopped thread right: the same registered action, label and icon wherever it stands. */
export function RowFix({ node, id }: { node: ListNode; id: ActionId }) {
	const ctx = useNeedsCtx(node);
	const found = entryOf(id, ctx);
	if (!found || "separator" in found) return null;
	const sent = !!ctx.facts.is?.sent;
	return (
		<button
			type="button"
			// Never `disabled`: that would drop the focus of whoever just pressed it.
			aria-disabled={found.disabled || undefined}
			onClick={() => !found.disabled && found.onSelect()}
			className="relative z-10 -my-0.5 inline-flex h-6 shrink-0 items-center gap-1 rounded-control px-1.5 text-meta font-medium text-danger outline-none hover:bg-surface-3 focus-visible:ring-2 focus-visible:ring-accent aria-disabled:text-text-3 touch:-my-2 touch:h-11"
			data-testid="row-fix"
			data-fix={id}
		>
			{found.icon && !sent && <found.icon className="size-3.5" aria-hidden />}
			{sent ? "Sent" : found.label}
		</button>
	);
}
