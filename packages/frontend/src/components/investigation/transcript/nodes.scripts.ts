// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { ScriptRunNode } from "./ScriptRunNode";
import type { TranscriptNodes } from "./types";

/** A project's scripts that ran at a moment (#1176). */
export const scriptNodes = {
	script_run: { Node: ScriptRunNode },
} satisfies TranscriptNodes;
