// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Server } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Refusal, ToolClientAction, ToolClientTarget } from "./grant.js";

/** A call the app may not make; the app gets the code. */
export class CallRefused extends Error {
	constructor(readonly code: Refusal | "limit_reached" | "not_settleable") {
		super(code);
	}
}

/** What a tool knows of the call it answers. */
export interface OutsideCall {
	/** The connected app's row. */
	clientId: string;
	/** The sign-in the call came with. Work it leaves behind keeps it, to be checked against later. */
	signInId: string;
	/** Ends when the app hangs up or its sign-in ends. */
	signal: AbortSignal;
	/**
	 * Throws unless the app may do this tool's action there, with its limits as they are now.
	 * Called right before the tool acts, for each thing it acts on, and before it gives a result.
	 * Null: before anything is known about where.
	 */
	check(target: ToolClientTarget | null, threadId?: string): Promise<void>;
}

/** A tool apps outside PrismaLens can call. Without an action there is nothing to check, so it names one. */
export interface OutsideTool {
	name: string;
	description: string;
	input: z.ZodObject;
	action: ToolClientAction;
	run(input: unknown, call: OutsideCall): Promise<object>;
}

/** The tools served. Every app sees them all, whatever its limits. */
export const outsideTools: OutsideTool[] = [];

const failed = (code: string, message: string) => ({
	content: [{ type: "text" as const, text: `${code}: ${message}` }],
	structuredContent: { error: { code, message } },
	isError: true,
});

const WORDS: Record<CallRefused["code"], string> = {
	off: "PrismaLens no longer lets this app in. The user has to sign it in again.",
	not_found: "No such thread or project, or this app may not reach it.",
	view_only: "The user lets this app only look.",
	above_level:
		"The user lets this app work only at a lower access level than this needs.",
	limit_reached: "This app has as many turns running as it may.",
	not_settleable: "Settling this thread would end something.",
};

/** The MCP server of one request; `call` makes what a tool with that action is given. */
export function outsideServer(
	version: string,
	call: (action: ToolClientAction) => OutsideCall,
): Server {
	const server = new Server(
		{ name: "prismalens", version },
		{ capabilities: { tools: {} } },
	);
	server.setRequestHandler("tools/list", () => ({
		tools: outsideTools.map(({ name, description, input }) => ({
			name,
			description,
			inputSchema: z.toJSONSchema(input) as { type: "object" },
		})),
	}));
	server.setRequestHandler("tools/call", async ({ params }) => {
		const tool = outsideTools.find((t) => t.name === params.name);
		if (!tool) return failed("unknown_tool", "There is no such tool.");
		try {
			const given = call(tool.action);
			await given.check(null);
			const input = tool.input.safeParse(params.arguments ?? {});
			if (!input.success)
				return failed("invalid_input", z.prettifyError(input.error));
			const value = await tool.run(input.data, given);
			return {
				content: [{ type: "text" as const, text: JSON.stringify(value) }],
				structuredContent: value as Record<string, unknown>,
			};
		} catch (error) {
			if (error instanceof CallRefused)
				return failed(error.code, WORDS[error.code]);
			throw error;
		}
	});
	return server;
}
