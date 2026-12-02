// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { Prisma } from "@prismalens/database";

export type PullSourceKind = "alertmanager" | "prometheus";

/** The connections the alert pull reads; Triggers lists the pull only while one exists (#1239). */
export function pullSourceWhere(
	kinds: readonly PullSourceKind[] = ["alertmanager", "prometheus"],
): Prisma.ConnectionWhereInput {
	const [only] = kinds;
	const templateId = kinds.length === 1 && only ? only : { in: [...kinds] };
	return { status: "ACTIVE", integration: { templateId } };
}
