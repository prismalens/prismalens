// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ThreadRow } from "@prismalens/contracts";

/** The sidebar's own Settle with its one Undo line; a thread's row anywhere else runs the same one. */
export const sidebarSettle: { run: ((t: ThreadRow) => void) | null } = { run: null };
