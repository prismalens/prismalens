// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { ORPCError } from "@orpc/nest";
import type { RunChoice } from "@prismalens/contracts";
import type { HarnessService } from "./harness.service.js";
import { HarnessSettingsError } from "./harness-settings-error.js";

export async function requireReadyHarness(
	harness: Pick<HarnessService, "resolveSelection" | "ensureReady">,
	requested: RunChoice = {},
): Promise<RunChoice> {
	const selection = await harness.resolveSelection(requested, {
		personStarted: true,
	});
	if (!selection.runnable) {
		throw new ORPCError("PRECONDITION_FAILED", {
			message: selection.reason,
			data: {
				failure: selection.failure,
				reason: selection.reason,
				harness: selection.harness,
			},
		});
	}
	const readiness = await harness
		.ensureReady(
			selection.harness,
			requested.model,
			requested.agentInstance ?? null,
		)
		.catch((err: unknown) => {
			// An explicit instance that is gone is refused in its own words (#1398).
			if (err instanceof HarnessSettingsError)
				throw new ORPCError("PRECONDITION_FAILED", {
					message: err.message,
					data: {
						failure: "not-ready",
						reason: err.message,
						harness: selection.harness,
					},
				});
			throw err;
		});
	if (!readiness.ready) {
		throw new ORPCError("PRECONDITION_FAILED", {
			message: readiness.reason,
			data: {
				failure: "not-ready",
				reason: readiness.reason,
				harness: selection.harness,
			},
		});
	}
	return { ...requested, harness: selection.harness };
}
