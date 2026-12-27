// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { AccessLevel } from "@prismalens/config/harness";
import { AccessLevelSchema } from "@prismalens/contracts";

/** A thread's stored level; null when none is stored or it can't be read. */
export const levelOf = (stored: string | null): AccessLevel | null =>
	AccessLevelSchema.safeParse(stored).data ?? null;
