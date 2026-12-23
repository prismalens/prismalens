// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { HarnessStatus } from "@prismalens/contracts";
import { accountStop, providerState } from "@/components/agent/agent-choice";

/** Ready once the agent answered a check; installed but silent needs a sign-in or a fix. */
export function agentReadiness(
	h: HarnessStatus | undefined,
	model?: string | null,
): "ready" | "signIn" | "missing" {
	if (!h?.installed || h.readiness?.state === "missing") return "missing";
	if (h.readiness && h.readiness.state !== "off" && !model)
		return h.readiness.ready ? "ready" : "signIn";
	if (h.readiness?.state === "incompatible") return "signIn";
	if (h.checked?.outcome !== "answers-acp") return "signIn";
	if (accountStop(h, model)) return "signIn";
	const login = providerState(h, model);
	return login === "signed-out" || login === "unchecked" ? "signIn" : "ready";
}
