// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { SCHEDULE_VIEW_ONLY } from "@prismalens/contracts";
import { Lock } from "lucide-react";

/** Why a device paired to view and answer sees no controls (#982). */
export function HostOnlyNote() {
	return (
		<p
			className="flex items-start gap-2.5 rounded-pool bg-surface-2 px-3.5 py-3 text-body text-text-2"
			data-testid="host-only-note"
		>
			<Lock className="mt-0.5 size-4 shrink-0" aria-hidden />
			<span>{SCHEDULE_VIEW_ONLY}</span>
		</p>
	);
}
