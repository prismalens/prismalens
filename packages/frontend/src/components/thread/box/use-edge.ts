// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { type RefObject, useEffect, useLayoutEffect, useRef } from "react";

/** `--dur-base` and `--ease-out`, for motion that starts from a measured place. */
const TIMING = { duration: 220, easing: "cubic-bezier(0.2,0,0,1)" };
const still = () =>
	window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? true;

/**
 * The box's lower edge eases to its new height, and a section pushed by one above glides there.
 * Rows are laid out at once, so nothing waits and nothing the pointer is on slides away.
 */
export function useEdge(
	box: RefObject<HTMLElement | null>,
	inner: RefObject<HTMLElement | null>,
) {
	const tops = useRef(new Map<Element, number>());
	const last = useRef<{ box: number; inner: number } | null>(null);
	const run = useRef<Animation | null>(null);
	const settle = useRef(() => {
		const outer = box.current;
		const list = inner.current;
		if (!outer || !list) return;
		const first = !last.current || still();
		for (const part of list.children as Iterable<HTMLElement>) {
			const was = tops.current.get(part);
			const top = part.offsetTop;
			tops.current.set(part, top);
			if (!first && was !== undefined && was !== top)
				part.animate(
					{ transform: [`translateY(${was - top}px)`, "none"] },
					{ ...TIMING, composite: "add" },
				);
		}
		if (last.current?.inner === list.offsetHeight) return;
		const from =
			run.current?.playState === "running"
				? outer.getBoundingClientRect().height
				: last.current?.box;
		run.current?.cancel();
		const to = outer.getBoundingClientRect().height;
		last.current = { box: to, inner: list.offsetHeight };
		if (first || from === undefined || Math.abs(to - from) < 1) return;
		run.current = outer.animate(
			{ height: [`${from}px`, `${to}px`], overflow: ["hidden", "hidden"] },
			TIMING,
		);
	});
	useLayoutEffect(() => settle.current());
	useEffect(() => {
		if (!inner.current) return;
		const seen = new ResizeObserver(() => settle.current());
		seen.observe(inner.current);
		return () => seen.disconnect();
	}, [inner]);
}
