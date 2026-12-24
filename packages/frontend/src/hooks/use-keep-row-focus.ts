// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { type RefObject, useCallback, useEffect, useRef } from "react";

const rowsIn = (el: HTMLElement | null) => [
	...(el?.querySelectorAll<HTMLElement>("[data-list-row]") ?? []),
];

/**
 * Focus stays in the list when the row or control that held it goes: on the same thread's row
 * where it stands now, else on the row that took its place. The returned call sends focus to a
 * thread's row once it is drawn (`null`: the first row), unless the person has gone elsewhere.
 */
export function useKeepRowFocus(ref: RefObject<HTMLElement | null>) {
	const held = useRef<{ el: Element; id: string; at: number } | null>(null);
	useEffect(() => {
		const note = (e: FocusEvent) => {
			const el = e.target;
			if (!(el instanceof Element)) return;
			const row = el.closest<HTMLElement>("[data-row]");
			const at = row && ref.current?.contains(row);
			held.current = at
				? {
						el,
						id: row.dataset.row ?? "",
						at: rowsIn(ref.current).findIndex((r) => row.contains(r)),
					}
				: null;
		};
		document.addEventListener("focusin", note);
		return () => document.removeEventListener("focusin", note);
	}, [ref]);
	useEffect(() => {
		const was = held.current;
		if (!was || was.el.isConnected) return;
		if (document.activeElement && document.activeElement !== document.body)
			return;
		const rows = rowsIn(ref.current);
		const next =
			rows.find((r) => r.dataset.id === was.id) ??
			rows[Math.min(was.at, rows.length - 1)];
		next?.focus({ preventScroll: true });
	});
	return useCallback(
		(id: string | null) => {
			const land = (tries: number) => {
				const at = document.activeElement;
				if (at && at !== document.body && !ref.current?.contains(at)) return;
				const rows = rowsIn(ref.current);
				const row = id ? rows.find((r) => r.dataset.id === id) : rows[0];
				if (row) row.focus({ preventScroll: true });
				else if (tries > 0) setTimeout(() => land(tries - 1), 50);
			};
			// Never within the same key press, which would open the row.
			setTimeout(() => land(60), 120);
		},
		[ref],
	);
}
