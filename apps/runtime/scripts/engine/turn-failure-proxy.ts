// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { createServer, type Server } from "node:http";

function afterTool(body: Buffer): boolean {
	const data = JSON.parse(body.toString()) as {
		messages?: { role: string; content?: { type: string }[] }[];
	};
	return (
		data.messages?.some(
			(m) =>
				m.role === "user" &&
				Array.isArray(m.content) &&
				m.content.some((c) => c.type === "tool_result"),
		) ?? false
	);
}

export async function startTurnFailureProxy(
	upstream: string,
): Promise<{ url: string; failed(): boolean; close(): Promise<void> }> {
	let failed = false;
	const base = upstream.replace(/\/$/, "");
	const server: Server = createServer(async (req, res) => {
		try {
			const chunks: Buffer[] = [];
			for await (const c of req) chunks.push(c as Buffer);
			const body = Buffer.concat(chunks);
			if (
				req.method === "POST" &&
				req.url?.split("?")[0] === "/v1/messages" &&
				afterTool(body)
			) {
				failed = true;
				res.writeHead(400, { "content-type": "application/json" }).end(
					JSON.stringify({
						type: "error",
						error: {
							type: "invalid_request_error",
							message: "R7-TURN-FAILED",
						},
					}),
				);
				return;
			}
			const headers = new Headers();
			const skip = new Set([
				"host",
				"content-length",
				"accept-encoding",
				"connection",
				"keep-alive",
				"transfer-encoding",
				"upgrade",
				"te",
				"trailer",
				"proxy-connection",
			]);
			for (const n of String(req.headers.connection ?? "").split(","))
				if (n.trim()) skip.add(n.trim().toLowerCase());
			for (const [k, v] of Object.entries(req.headers)) {
				if (v === undefined || skip.has(k)) continue;
				headers.set(k, Array.isArray(v) ? v.join(", ") : v);
			}
			headers.set("accept-encoding", "identity");
			const up = await fetch(`${base}${req.url ?? ""}`, {
				method: req.method,
				headers,
				...(chunks.length ? { body } : {}),
			});
			const out: Record<string, string> = {};
			up.headers.forEach((v, k) => {
				if (
					!["content-length", "content-encoding", "transfer-encoding"].includes(
						k,
					)
				)
					out[k] = v;
			});
			res.writeHead(up.status, out);
			if (up.body) for await (const part of up.body) res.write(part);
			res.end();
		} catch (e) {
			if (res.headersSent) res.destroy();
			else res.writeHead(502).end(String(e));
		}
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const address = server.address();
	const port = typeof address === "object" && address ? address.port : 0;
	return {
		url: `http://127.0.0.1:${port}`,
		failed: () => failed,
		close: () => new Promise<void>((resolve) => server.close(() => resolve())),
	};
}
