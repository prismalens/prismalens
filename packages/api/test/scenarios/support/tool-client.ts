// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { resultValue } from "@prismalens/integrations/harness";
import type { ScenarioApp } from "./scenario-app.js";

export interface ToolAnswer {
	isError: boolean;
	value: Record<string, unknown>;
}

/**
 * Calls a thread's gateway tools over HTTP, one request each. A second lease would replace the
 * first one's token, so every caller of a thread shares one lease and sends its own request.
 */
export async function toolClient(pl: ScenarioApp, threadId: string) {
	const lease = await (await pl.gateway()).lease(
		threadId,
		"prismalens-race",
		undefined,
		undefined,
		{
			subject: "none",
			owes: "answer",
			attended: true,
		},
	);
	if (!lease) throw new Error("no gateway lease");
	let id = 0;
	return async (
		name: string,
		args: Record<string, unknown>,
	): Promise<ToolAnswer> => {
		const res = await fetch(lease.url, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
				"mcp-protocol-version": "2025-06-18",
				authorization: `Bearer ${lease.token}`,
			},
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: ++id,
				method: "tools/call",
				params: { name, arguments: args },
			}),
		});
		const text = await res.text();
		const data = text.startsWith("{")
			? text
			: text
					.split("\n")
					.find((l) => l.startsWith("data: "))
					?.slice(6);
		const result = (data ? JSON.parse(data) : {}).result as
			| { isError?: boolean; content: { text: string }[] }
			| undefined;
		if (!result)
			throw new Error(
				`tools/call ${name} → ${res.status}: ${text.slice(0, 300)}`,
			);
		return {
			isError: result.isError === true,
			value: resultValue(result.content[0]?.text ?? "null"),
		};
	};
}
