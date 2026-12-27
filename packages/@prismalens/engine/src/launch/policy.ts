// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { LaunchPolicy } from "@prismalens/agent-host";

/**
 * PrismaLens's own secrets: every `PRISMALENS_*` name and the telemetry
 * source tokens it reads by name.
 */
export const PRISMALENS_OWN_SECRETS = {
	prefixes: ["PRISMALENS_"],
	names: ["PROMETHEUS_TOKEN", "ALERTMANAGER_TOKEN", "LOKI_TOKEN"],
} as const;

/**
 * A run's launch policy, whoever started the thread: the user's environment minus PrismaLens's own
 * secrets, or named variables only once the user turns that on (#817).
 */
export function prismalensLaunchPolicy(
	opts: { strict?: boolean } = {},
): LaunchPolicy {
	return {
		userSetup: "inherit",
		floor: opts.strict
			? { mode: "allowlist" }
			: {
					mode: "inherit-minus-own-secrets",
					ownSecrets: PRISMALENS_OWN_SECRETS,
				},
		refuseEnvPrefixes: PRISMALENS_OWN_SECRETS.prefixes,
		refuseEnvNames: PRISMALENS_OWN_SECRETS.names,
	};
}
