// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { logStacks, logsAcknowledged } from "./server-warnings";

// Playwright kills the web servers after global teardown and before a reporter's onEnd, and
// the log transport writes on its own thread: each server acknowledges its log here (#1372).
export default async function serverWarningsTeardown(): Promise<void> {
	await logsAcknowledged(logStacks());
}
