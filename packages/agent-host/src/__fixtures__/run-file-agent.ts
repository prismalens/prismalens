// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { AGENT_REGISTRY, type AgentDescriptor } from "../registry/agents.js";
import { GATEWAY_RUN_FILE, inConfigDir } from "../registry/row.js";

export const runFileAgent: AgentDescriptor = {
	...AGENT_REGISTRY.grok,
	binary: "run-file-test-agent",
	gatewayDelivery: "mcp-config-file",
	acpArgs: (env) =>
		env.runFile
			? ["--acp", "--mcp-config", inConfigDir(env, GATEWAY_RUN_FILE)]
			: ["--acp"],
	configFiles: (env): Record<string, string> =>
		env.gateway
			? {
					[GATEWAY_RUN_FILE]: JSON.stringify({
						mcpServers: {
							[env.gateway.name]: {
								type: "http",
								url: env.gateway.url,
								headers: { Authorization: "Bearer " + env.gateway.token },
							},
						},
					}),
				}
			: {},
};
