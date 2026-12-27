// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { LIVE_WORKFLOW_STATUSES } from "@prismalens/wire";
import type { Prisma } from "../store/index.js";
import { LIVE_SUB_STATES } from "./pr-subscriptions/ends.js";

/**
 * Work a thread still owes: a live run, a command left running, a pending wake whatever its due time, a cron
 * with a fire to come or waiting, a message in line, a live PR watch, a wait for another thread, or an
 * open ask (#1334 L2). What a Stop or the person paused owes nothing until it is resumed.
 */
export const OUTSTANDING: Prisma.ThreadWhereInput[] = [
	{ status: { in: [...LIVE_WORKFLOW_STATUSES] as string[] } },
	{ commands: { some: { state: "running" } } },
	{ wakes: { some: { state: "pending", stoppedAt: null } } },
	// Held or not: a message in line is never put away unread.
	{ queueItems: { some: { state: "waiting" } } },
	{
		cronJobs: {
			some: {
				stoppedAt: null,
				OR: [
					{ nextAt: { not: null }, pausedAt: null },
					{ pendingSince: { not: null } },
				],
			},
		},
	},
	{ treeWaits: { some: {} } },
	{
		prSubscriptions: {
			some: { state: { in: [...LIVE_SUB_STATES] }, stoppedAt: null },
		},
	},
	{
		pendingActions: {
			some: { state: { in: ["pending", "approved", "executing"] } },
		},
	},
];
