// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { AgentInstallJob } from "@prismalens/contracts";

export function installText({ phase, version, outcome }: AgentInstallJob) {
	if (outcome?.result === "failed")
		return `${version} failed. ${outcome.reason ?? "Try again or use your own install."}`;
	if (outcome?.result === "installed")
		return `${version} installed.${outcome.reason ? ` ${outcome.reason}` : ""}`;
	if (outcome?.result === "cancelled") return `${version} download cancelled.`;
	return `${phase === "checking" ? "Checking" : phase === "cancelling" ? "Cancelling" : "Downloading"} ${version}…`;
}
