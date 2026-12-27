// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { AgentInstallJob } from "@prismalens/contracts";

/** `Codex 1.3.0`, `Codex adapter 2.1.0`, or `Codex 1.3.0 with adapter 2.1.0` for a pair. */
export function copyName(
	label: string,
	change: Pick<AgentInstallJob, "target" | "version" | "pair">,
) {
	const { target, version, pair } = change;
	if (target !== "adapter")
		return `${label} ${version}${pair ? ` with adapter ${pair}` : ""}`;
	return pair
		? `${label} ${pair} with adapter ${version}`
		: `${label} adapter ${version}`;
}

export function installText({ phase, version, outcome }: AgentInstallJob) {
	if (outcome?.result === "failed")
		return `${version} failed. ${outcome.reason ?? "Try again or use your own install."}`;
	if (outcome?.result === "installed")
		return `${version} installed.${outcome.reason ? ` ${outcome.reason}` : ""}`;
	if (outcome?.result === "cancelled") return `${version} download cancelled.`;
	if (phase === "waiting")
		return `${version} is ready. It installs when this agent's runs end.`;
	return `${phase === "checking" ? "Checking" : phase === "cancelling" ? "Cancelling" : "Downloading"} ${version}…`;
}
