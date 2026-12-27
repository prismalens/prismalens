// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ToolSuccess } from "../../integrations/harness/index.js";

/** An answer in plain lines, which cost an agent far less than the same facts as JSON. */
export const said = (text: string): ToolSuccess => ({ value: text, text });
