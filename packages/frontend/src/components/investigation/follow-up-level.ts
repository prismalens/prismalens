// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { AccessLevel } from "@prismalens/config/harness";
import {
	fidelityAccess,
	type InvestigationWithRelations,
} from "@prismalens/contracts";
import { startedByUser } from "@/components/run/trigger-types";

/**
 * The level a run's follow-up or recheck goes at: the run's own, or the
 * person's Settings for an ended alert-started run (#673 w6-13).
 */
export function runFollowUpLevel(
	inv: InvestigationWithRelations | null | undefined,
	settings: AccessLevel,
	live: boolean,
): AccessLevel {
	if (!live && !startedByUser(inv?.triggerType)) return settings;
	return (
		inv?.accessLevel ??
		(inv?.report?.fidelity
			? fidelityAccess(inv.report.fidelity, inv.agentMode)
			: undefined) ??
		"supervised"
	);
}
