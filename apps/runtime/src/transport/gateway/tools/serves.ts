// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { HarnessServes } from "../../../integrations/harness/index.js";
import { EVERY_SUBJECT } from "../../../integrations/harness/index.js";

/** Every subject with records to read: all but a no-subject thread (#1020). */
export const SCOPED: HarnessServes = {
	subjects: ["project", "schedule"],
};
export const ANYWHERE: HarnessServes = { subjects: EVERY_SUBJECT };
