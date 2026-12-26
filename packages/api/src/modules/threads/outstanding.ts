// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { LIVE_WORKFLOW_STATUSES } from "@prismalens/contracts";
import type { Prisma } from "@prismalens/database";
import { LIVE_SUB_STATES } from "./pr-subscriptions/ends.js";

/**
 * Work a thread still owes: a live run, a pending wake whatever its due time, a cron
 * with a fire to come or waiting, a message in line, a live PR watch, or an open ask (#1334 L2).
 */
export const OUTSTANDING: Prisma.InvestigationWhereInput[] = [
	{ status: { in: [...LIVE_WORKFLOW_STATUSES] as string[] } },
	{ wakes: { some: { state: "pending" } } },
	// Held or not: a message in line is never put away unread.
	{ queueItems: { some: { state: "waiting" } } },
	{
		cronJobs: {
			some: {
				OR: [{ nextAt: { not: null } }, { pendingSince: { not: null } }],
			},
		},
	},
	{ prSubscriptions: { some: { state: { in: [...LIVE_SUB_STATES] } } } },
	{
		pendingActions: {
			some: { state: { in: ["pending", "approved", "executing"] } },
		},
	},
];
