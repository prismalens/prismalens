// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { createMcpHandler } from "@modelcontextprotocol/server";
import { Logger } from "../../host/logger/index.js";

const logger = new Logger({ context: "Gateway" });

/** The MCP SDK's own notice for the response mode chosen here (#1024 surface F). */
const SDK_MODE_NOTICE = /^responseMode: 'json' drops mid-call notifications/;

/**
 * Runs `make` with the MCP SDK's startup notice about JSON responses sent to debug:
 * the SDK prints it unconditionally for the mode picked here on purpose.
 */
export function quietly<T>(make: () => T): T {
	const warn = console.warn;
	console.warn = (...args: unknown[]) => {
		if (typeof args[0] === "string" && SDK_MODE_NOTICE.test(args[0]))
			logger.debug(args[0]);
		else warn(...args);
	};
	try {
		return make();
	} finally {
		console.warn = warn;
	}
}

/** An MCP handler that answers in JSON. Every MCP server in the API is made here. */
export const jsonMcpHandler = (
	serverFor: Parameters<typeof createMcpHandler>[0],
	onerror: (error: Error) => void,
) =>
	quietly(() => createMcpHandler(serverFor, { responseMode: "json", onerror }));
