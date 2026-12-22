// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { CanonicalEvent } from "@prismalens/contracts";

export function recordingEvents(
	_recording: unknown,
	_opts: { runId: string },
): CanonicalEvent[] {
	throw new Error("not implemented");
}
export function comparable(_events: CanonicalEvent[]): unknown[] {
	throw new Error("not implemented");
}
