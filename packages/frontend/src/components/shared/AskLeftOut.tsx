// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { AskLeftOut as LeftOut } from "@prismalens/contracts";
import { leftOutLine } from "@/lib/ask-lines";

/** Beside an ask's buttons, never inside its scrolling text, so nobody approves a part unawares. */
export function AskLeftOut({ leftOut }: { leftOut: LeftOut | undefined }) {
	if (!leftOut) return null;
	return (
		<p className="m-0 text-meta text-warn" data-testid="ask-left-out">
			{leftOutLine(leftOut)}
		</p>
	);
}
