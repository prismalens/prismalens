#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
//
// An ACP agent with a child of its own that never exits by itself. A turn answers with both
// process ids, as JSON, so a test can see that neither is left.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

const own = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
	stdio: "ignore",
	windowsHide: true,
});
const send = (msg) =>
	process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...msg })}\n`);

createInterface({ input: process.stdin }).on("line", (line) => {
	const { id, method } = JSON.parse(line);
	if (method === "initialize") send({ id, result: { protocolVersion: 1 } });
	if (method === "session/new") send({ id, result: { sessionId: "s1" } });
	if (method !== "session/prompt") return;
	const text = JSON.stringify({ agent: process.pid, child: own.pid });
	send({
		method: "session/update",
		params: {
			sessionId: "s1",
			update: {
				sessionUpdate: "agent_message_chunk",
				content: { type: "text", text },
			},
		},
	});
	send({ id, result: { stopReason: "end_turn" } });
});
