// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Fragment, useRef } from "react";
import { cn } from "@/lib/utils";
import { Hint } from "./Hint";

/**
 * A path or URL on one line that, when it does not fit, loses its start, not its
 * end: two clones differ in their last folder. Its hint has the whole; touch wraps.
 */
export function PathTail({
	path,
	className,
	testId,
}: {
	path: string;
	className?: string;
	testId?: string;
}) {
	const el = useRef<HTMLSpanElement>(null);
	return (
		<Hint
			label={path}
			skip={() =>
				!el.current || el.current.scrollWidth <= el.current.clientWidth
			}
		>
			<span
				ref={el}
				dir="rtl"
				className={cn(
					"block truncate text-left pointer-coarse:whitespace-normal pointer-coarse:break-words",
					className,
				)}
				data-full-text=""
				data-testid={testId}
			>
				<bdi dir="ltr">{path}</bdi>
			</span>
		</Hint>
	);
}

/** The whole path, over as many lines as it needs, broken after a slash where it can be. */
export const PathWhole = ({ path }: { path: string }) =>
	Array.from(path.matchAll(/[^\\/]*[\\/]|[^\\/]+$/g), (part) => (
		<Fragment key={part.index}>
			{part[0]}
			<wbr />
		</Fragment>
	));
