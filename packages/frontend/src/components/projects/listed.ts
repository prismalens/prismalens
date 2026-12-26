// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { KeyboardEvent } from "react";

/** Up and Down move along a list of buttons. */
export function moveInList(e: KeyboardEvent<HTMLElement>) {
	const by = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
	if (!by) return;
	const all = [...e.currentTarget.querySelectorAll("button")];
	const at = all.indexOf(document.activeElement as HTMLButtonElement);
	all[at + by]?.focus();
	e.preventDefault();
}
export const LISTED = "-mx-1 min-h-0 flex-1 overflow-y-auto px-1";
export const LISTED_ROW =
	"flex min-h-10 w-full items-center gap-2.5 rounded-control px-2.5 text-left text-body text-text-1 outline-none hover:bg-row-hover focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset aria-pressed:bg-surface-3 touch:min-h-12";
