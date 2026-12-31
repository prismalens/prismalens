// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { defineClosed } from "@prismalens/wire/registry";

const TRIGGER_TYPES = {
	/** A person started it. */
	manual: { byUser: true },
	scheduled: { byUser: false },
};
type TriggerType = keyof typeof TRIGGER_TYPES;

/** How a run was started (#811), by its stored trigger type. */
export const triggerTypes = defineClosed(
	"triggerType",
	Object.keys(TRIGGER_TYPES) as TriggerType[],
	TRIGGER_TYPES,
);

/** No trigger type is a person's own start; one an older version stored is PrismaLens's. */
export function startedByUser(triggerType: string | null | undefined): boolean {
	return !triggerType || triggerType === "manual";
}
