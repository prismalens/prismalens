// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// A stand-in ACP agent for Send now. `bg` in a prompt starts a helper that outlives the turn;
// any other prompt answers `Heard: <prompt>` after 300 ms. A cancel ends the open turn, else the
// helper, else it is kept for the next prompt. AGENT_LOG gets every message, one JSON line each.
import { appendFileSync } from "node:fs";
import { createServer } from "node:http";
import { createInterface } from "node:readline";

// OpenCode's session API, which a run gives its rules to before the first prompt.
const at = process.argv.indexOf("--port");
if (at > 0)
	createServer((req, res) => {
		if (req.method === "GET") {
			res.writeHead(200, { "content-type": "text/event-stream" });
			return res.write('data: {"type":"server.connected","properties":{}}\n\n');
		}
		let body = "";
		req.on("data", (c) => (body += c));
		req.on("end", () => {
			res.writeHead(200, { "content-type": "application/json" });
			res.end(
				JSON.stringify({
					id: req.url.split(/[/?]/)[2],
					permission: JSON.parse(body).permission,
				}),
			);
		});
	})
		.listen(Number(process.argv[at + 1]), "127.0.0.1")
		.unref();

const log = (dir, m) =>
	appendFileSync(process.env.AGENT_LOG, `${JSON.stringify({ dir, ...m })}\n`);
const send = (m) => {
	log("out", m);
	process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...m })}\n`);
};
const sessionId = "ses_scripted";
const helperIs = (status) =>
	send({
		method: "opencode/session/child_update",
		params: {
			rootSessionId: sessionId,
			parentSessionId: sessionId,
			childSessionId: "helper",
			title: "helper",
			type: "status",
			status,
		},
	});
let endOpenTurn = null;
let helper = false;
let kept = false;

createInterface({ input: process.stdin }).on("line", (raw) => {
	const m = JSON.parse(raw);
	log("in", m);
	const answer = (result) => send({ id: m.id, result });
	if (m.method === "initialize")
		return answer({ protocolVersion: 1, agentCapabilities: {} });
	if (m.method === "session/new")
		return answer({
			sessionId,
			modes: {
				currentModeId: "build",
				availableModes: [{ id: "build", name: "Build" }],
			},
		});
	if (m.method === "session/cancel") {
		if (endOpenTurn) endOpenTurn("cancelled");
		else if (helper) {
			helper = false;
			helperIs("interrupted");
		} else kept = true;
		return;
	}
	if (m.method !== "session/prompt")
		return m.id === undefined ? undefined : answer({});
	const text = m.params.prompt.map((p) => p.text ?? "").join("\n");
	let timer;
	endOpenTurn = (stopReason) => {
		clearTimeout(timer);
		endOpenTurn = null;
		answer({ stopReason });
	};
	if (kept) {
		kept = false;
		return endOpenTurn("cancelled");
	}
	const say = (words) =>
		send({
			method: "session/update",
			params: {
				sessionId,
				update: {
					sessionUpdate: "agent_message_chunk",
					content: { type: "text", text: words },
				},
			},
		});
	if (text === "bg") {
		say("Started a helper.");
		helper = true;
		helperIs("running");
		return endOpenTurn("end_turn");
	}
	timer = setTimeout(() => {
		say(`Heard: ${text}`);
		endOpenTurn("end_turn");
	}, 300);
});
