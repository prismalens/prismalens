// An ACP agent that discovers models the way Claude Code 2.1.353 under claude-agent-acp 0.109.0 does:
// each session starts the CLI, which lists the models cached by an earlier start and only then
// fetches GET /v1/models into that cache (spike in the PR adding this fixture).
import {
	appendFileSync,
	mkdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

const send = (msg) => process.stdout.write(`${JSON.stringify(msg)}\n`);
const cache = join(process.env.CLAUDE_CONFIG_DIR, "gateway-models.json");
const base = process.env.ANTHROPIC_BASE_URL;
let sessions = 0;

function cached() {
	try {
		return JSON.parse(readFileSync(cache, "utf8"));
	} catch {
		return [];
	}
}

function startCli() {
	if (process.env.CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY !== "1" || !base)
		return;
	fetch(`${base}/v1/models?limit=1000`, {
		headers: { authorization: `Bearer ${process.env.ANTHROPIC_AUTH_TOKEN}` },
	})
		.then((res) => res.json())
		.then((body) => {
			mkdirSync(process.env.CLAUDE_CONFIG_DIR, { recursive: true });
			const ids = body.data
				.map((m) => m.id)
				.filter((id) => /claude|anthropic/i.test(id));
			writeFileSync(cache, JSON.stringify(ids));
		})
		.catch(() => {});
}

createInterface({ input: process.stdin }).on("line", (line) => {
	if (!line.trim()) return;
	const msg = JSON.parse(line);
	if (msg.method === "initialize") {
		send({
			jsonrpc: "2.0",
			id: msg.id,
			result: {
				protocolVersion: 1,
				agentInfo: { name: "fake-claude", version: "0" },
			},
		});
	} else if (msg.method === "session/new") {
		if (process.env.FAKE_SESSION_LOG)
			appendFileSync(process.env.FAKE_SESSION_LOG, "session/new\n");
		const refusal = process.env.FAKE_RELIST_ERROR;
		if (sessions > 0 && refusal) {
			send({
				jsonrpc: "2.0",
				id: msg.id,
				error:
					refusal === "auth"
						? { code: -32000, message: "Authentication required" }
						: { code: -32603, message: "relist refused" },
			});
			return;
		}
		const ids = ["default", "sonnet", ...cached()];
		startCli();
		sessions += 1;
		send({
			jsonrpc: "2.0",
			id: msg.id,
			result: {
				sessionId: `s${sessions}`,
				configOptions: [
					{
						id: "model",
						name: "Model",
						category: "model",
						type: "select",
						currentValue: "default",
						options: ids.map((id) => ({ value: id, name: id })),
					},
				],
			},
		});
		if (process.env.FAKE_EXIT_AFTER_SESSION)
			setTimeout(() => process.exit(0), 50);
	}
});
