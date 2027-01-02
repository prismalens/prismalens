// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useMemo } from "react";
import { painted } from "@/components/kit/CommandText";
import { usePaint } from "@/lib/highlight";
import { useMode } from "@/lib/providers/theme-provider";
import { cn } from "@/lib/utils";

/** An edit's lines in the file's colours, marked by sign and tint. */
export function ChangeLines({
	text,
	path,
}: {
	/** Each line starts with "+", "-" or a space. */
	text: string;
	path?: string;
}) {
	const lines = useMemo(() => text.split("\n"), [text]);
	const code = useMemo(() => lines.map((l) => l.slice(1)).join("\n"), [lines]);
	const paint = usePaint(code, { path }, useMode());
	let at = 0;
	return (
		<pre
			className="m-0 font-mono text-mono whitespace-pre-wrap text-text-1 [overflow-wrap:anywhere]"
			data-testid="step-change"
		>
			{lines.map((line) => {
				const from = at;
				// An empty line can come without its leading space; `code` holds it as one all the same.
				const to = from + Math.max(line.length - 1, 0);
				at = to + 1;
				const sign = line[0] ?? " ";
				return (
					<span
						key={from}
						className={cn(
							"flex min-h-[1lh]",
							sign === "+" && "bg-ok/10",
							sign === "-" && "bg-danger/10",
						)}
					>
						<span
							className={cn(
								"w-5 shrink-0 text-center",
								sign === "+" && "text-ok",
								sign === "-" && "text-danger",
							)}
						>
							{sign}
						</span>
						<span className="min-w-0 flex-1">
							{painted(code, paint, from, to)}
						</span>
					</span>
				);
			})}
		</pre>
	);
}
