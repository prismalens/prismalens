// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { type ReactNode, useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";

/** `--dur-fast`: how long what left is still drawn. */
export const LEAVE_MS = 150;

/**
 * What comes and goes in a place that is kept for it: it fades, and nothing beside it moves.
 * On its way out it is out of reach. There from the start, it does not enter.
 */
export function Stay({
	show,
	className,
	children,
}: {
	show: boolean;
	className?: string;
	children: ReactNode;
}) {
	const last = useRef(children);
	if (show) last.current = children;
	const [away, setAway] = useState(!show);
	const [came, setCame] = useState(!show);
	useEffect(() => {
		if (show) {
			setAway(false);
			return;
		}
		setCame(true);
		const id = window.setTimeout(() => setAway(true), LEAVE_MS);
		return () => window.clearTimeout(id);
	}, [show]);
	if (!show && away) return null;
	return (
		<span
			inert={!show}
			className={cn(
				"flex min-w-0",
				show ? came && "fade-come" : "fade-go",
				className,
			)}
		>
			{last.current}
		</span>
	);
}

/** A count on a chip or a line: a digit that changes gives way, the others stand. Read aloud whole. */
export function Count({ children }: { children: string }) {
	const drawn = useRef(false);
	useEffect(() => {
		drawn.current = true;
	}, []);
	return (
		<>
			<span className="sr-only">{children}</span>
			<span aria-hidden className="inline-flex">
				{[...children].map((c, i) => (
					<Digit key={`${children.length - i}${c}`} fresh={drawn.current}>
						{c}
					</Digit>
				))}
			</span>
		</>
	);
}

function Digit({ fresh, children }: { fresh: boolean; children: string }) {
	const [cls] = useState(fresh ? "digit-come" : undefined);
	return <span className={cls}>{children}</span>;
}
