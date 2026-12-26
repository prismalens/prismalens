// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { AnswerAskResult } from "@prismalens/contracts";
import { ToastAction } from "@/components/ui/toast";
import { ALWAYS_PLACE, allowanceLine } from "@/lib/ask-lines";
import { confirmed } from "@/lib/feedback";

type Standing = NonNullable<AnswerAskResult["standing"]>;

/** Says what an Always allow now covers, with its way back and its way to every project. */
export function confirmAlways(
	standing: Standing,
	change: {
		remove: (id: string) => void;
		/** Calls `done` once it counts in every project. */
		widen: (id: string, done: () => void) => void;
	},
) {
	const { id, place } = standing;
	const widen = (held: string) =>
		change.widen(held, () =>
			confirmAlways({ ...standing, place: "everywhere" }, change),
		);
	confirmed({
		what: "Always allowed",
		detail: `${allowanceLine(standing)} ${ALWAYS_PLACE[place]}`,
		...(id
			? {
					action: (
						<span className="flex shrink-0 gap-1.5">
							{place !== "everywhere" && (
								<ToastAction
									altText="Always allow it in every project"
									onClick={() => widen(id)}
									data-testid="always-everywhere"
								>
									In every project
								</ToastAction>
							)}
							<ToastAction
								altText="Undo"
								onClick={() => change.remove(id)}
								data-testid="always-undo"
							>
								Undo
							</ToastAction>
						</span>
					),
				}
			: {}),
	});
}
