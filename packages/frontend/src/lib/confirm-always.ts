// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { AnswerAskResult } from "@prismalens/contracts";
import { allowanceLine } from "@/lib/ask-lines";
import { confirmed } from "@/lib/feedback";

/** Says what an Always allow now covers, with its way back. The call it answered runs on. */
export function confirmAlways(
	standing: NonNullable<AnswerAskResult["standing"]>,
	remove: (id: string) => void,
) {
	const { id, place } = standing;
	confirmed({
		what: "Always allowed",
		detail: `${allowanceLine(standing)} in this ${place}`,
		...(id
			? {
					action: {
						label: "Undo",
						onClick: () => remove(id),
						testId: "always-undo",
					},
				}
			: {}),
	});
}
