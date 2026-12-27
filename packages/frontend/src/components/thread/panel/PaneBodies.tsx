// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Apart from the page: it draws only once a pane opens (#1130).
import type { ReactNode } from "react";
import { Help } from "@/components/kit/Help";

/** A pane that cannot work here: one short line, the why and next step behind `?` (sheet §0.3). */
export function PaneUnavailable({
	title,
	why,
	action,
	testId,
}: {
	title: string;
	why: string;
	action?: ReactNode;
	testId: string;
}) {
	return (
		<div className="grid flex-1 place-items-center p-6" data-testid={testId}>
			<div className="flex max-w-[31rem] flex-col items-center gap-2">
				<p className="flex items-center gap-1.5 text-body text-text-2">
					{title}
					<Help about={title} text={why} />
				</p>
				{action}
			</div>
		</div>
	);
}
