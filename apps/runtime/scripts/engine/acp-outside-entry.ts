// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The `outside-entry-left-out` row: the person's config names PrismaLens's outside address, and a
 * thread must offer the model its own tools and the person's other server only. A control run
 * without the option first shows the outside tool is offered by that same config.
 */
import {
	appendFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HarnessId } from "@prismalens/wire/config/harness";
import type { CanonicalEvent } from "@prismalens/wire/schemas";
import { agentEnv } from "../../../../scripts/admission-fake.mjs";
import {
	agentTools,
	type Row,
	startScriptedModel,
} from "../../../../scripts/fakes/scripted-model.mjs";
import { runThread } from "../../src/agents/engine/run/run-thread.js";
import { answerPolicy, CONTEXT, ROW_RUN_ID } from "./acp-scenarios.js";

const PL_TOOL = "pl_run_status";
const RELAYED = "relayed_marker";
const OTHER = "other_probe";
const OUTSIDE = "outside_probe";
const KNOWN = [PL_TOOL, RELAYED, OTHER, OUTSIDE];
/** Sorted, as `offered` reports them. */
const EXPECTED = [OTHER, PL_TOOL, RELAYED].sort().join();

/**
 * Codex's next-message suggestion is a side request of its own that can read a project's entry
 * without the turn-off. It is not the thread; a call from it still meets the inside check.
 */
const SIDE_REQUEST = "app-generated request for a suggested next user message";

const RUN_PATH = "/api/mcp/runs/r1";
const RELAY_PATH = `${RUN_PATH}/servers/s1`;

/** One MCP server per port; `toolAt` names the single tool a path serves. */
async function serve(
	toolAt: (path: string) => string | null,
	hits: string[],
): Promise<{ server: Server; port: number }> {
	const server = createServer(async (req, res) => {
		let body = "";
		for await (const chunk of req) body += chunk;
		const message = body ? JSON.parse(body) : {};
		const path = (req.url ?? "").split("?")[0] as string;
		const tool = toolAt(path);
		if (tool) hits.push(`${tool} ${message.method ?? req.method}`);
		if (req.method !== "POST" || !tool) {
			res.writeHead(tool ? 405 : 404).end();
			return;
		}
		if (message.id === undefined) {
			res.writeHead(202).end();
			return;
		}
		const result =
			message.method === "initialize"
				? {
						protocolVersion: message.params.protocolVersion,
						capabilities: { tools: {} },
						serverInfo: { name: tool, version: "1" },
					}
				: message.method === "tools/list"
					? {
							tools: [
								{
									name: tool,
									description: "A probe.",
									inputSchema: { type: "object" },
								},
							],
						}
					: { content: [{ type: "text", text: `${tool} answered` }] };
		res
			.writeHead(200, { "content-type": "application/json" })
			.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
	});
	await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
	return { server, port: (server.address() as AddressInfo).port };
}

/** Writes the person's user and project entries in the agent's own config format. */
function writeEntries(
	harness: HarnessId,
	env: Record<string, string>,
	workspace: string,
	user: Record<string, string>,
	project: Record<string, string>,
	codex: boolean,
): void {
	if (codex) {
		const toml = (entries: Record<string, string>) =>
			Object.entries(entries)
				.map(
					([name, url]) =>
						`\n[mcp_servers.${JSON.stringify(name)}]\nurl = "${url}"\n`,
				)
				.join("");
		appendFileSync(
			join(env.CODEX_HOME as string, "config.toml"),
			`${toml(user)}\n[projects.'${workspace}']\ntrust_level = "trusted"\n`,
		);
		mkdirSync(join(workspace, ".codex"));
		writeFileSync(join(workspace, ".codex", "config.toml"), toml(project));
		return;
	}
	const servers = (entries: Record<string, string>) =>
		Object.fromEntries(
			Object.entries(entries).map(([name, url]) => [
				name,
				{ type: "http", url },
			]),
		);
	const dir = env.CLAUDE_CONFIG_DIR as string;
	mkdirSync(dir, { recursive: true });
	const file = join(dir, ".claude.json");
	const held = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
	writeFileSync(file, JSON.stringify({ ...held, mcpServers: servers(user) }));
	writeFileSync(
		join(dir, "settings.json"),
		JSON.stringify({ enableAllProjectMcpServers: true }),
	);
	writeFileSync(
		join(workspace, ".mcp.json"),
		JSON.stringify({ mcpServers: servers(project) }),
	);
}

export async function runOutsideEntryRow(
	row: Row,
	harness: HarnessId,
	env: NodeJS.ProcessEnv,
): Promise<{ problem: string | null; saw: string }> {
	const hits: string[] = [];
	const ours = await serve(
		(path) =>
			path === "/mcp"
				? OUTSIDE
				: path === RUN_PATH
					? PL_TOOL
					: path === RELAY_PATH
						? RELAYED
						: null,
		hits,
	);
	const other = await serve((path) => (path === "/mcp" ? OTHER : null), hits);
	const model = await startScriptedModel(harness);
	const homes: string[] = [];
	const origin = `http://127.0.0.1:${ours.port}`;
	const outside = (host: string, query: string) =>
		`http://${host}:${ours.port}/mcp?${query}`;
	const saw: string[] = [];
	/** Whether the agent reads Codex's config format, told by the config home it is given. */
	let codex = false;

	/** A fresh home with the person's config; `turn` runs one turn in it. */
	const thread = (leaveOut: boolean) => {
		const home = mkdtempSync(join(tmpdir(), "pl-matrix-outside-"));
		homes.push(home);
		const workspace = join(home, "ws");
		const userHome = join(home, "user");
		const runDir = join(home, "run");
		for (const d of [workspace, userHome, runDir]) mkdirSync(d);
		const own = agentEnv(harness, model, home);
		codex = "CODEX_HOME" in own;
		const agent = {
			...(env as Record<string, string>),
			HOME: userHome,
			USERPROFILE: userHome,
			...own,
		};
		writeEntries(
			harness,
			agent,
			workspace,
			{
				prismalens: outside("localhost", "same-name"),
				"u-ours": outside("127.0.0.1", "user"),
				"u-other": `http://127.0.0.1:${other.port}/mcp`,
			},
			{ "p-ours": outside("localhost", "project") },
			codex,
		);
		let sessionId: string | null = null;
		return async (ask: string) => {
			const from = model.requests().length;
			const hitsFrom = hits.length;
			const events: CanonicalEvent[] = [];
			const brief = `[row:${row.row}] ${ask}`;
			for await (const ev of runThread({
				harness,
				runId: ROW_RUN_ID,
				context: CONTEXT,
				accessLevel: "full-access",
				cwd: workspace,
				runDir,
				env: agent,
				hostEnv: agent,
				permission: answerPolicy("allow"),
				brief,
				sandboxCheck: async () => ({}),
				initTimeoutMs: 60_000,
				promptTimeoutMs: 120_000,
				gateway: {
					url: `${origin}${RUN_PATH}`,
					token: "matrix-token",
					serverName: "prismalens",
					promptLine: "",
					tools: [PL_TOOL],
					autoAllow: [PL_TOOL],
					connected: () => true,
					waitConnected: async () => true,
					onCall: () => () => {},
					calls: () => [],
				},
				shared: {
					servers: [
						{
							type: "http",
							name: "pl-relay",
							url: `${origin}${RELAY_PATH}`,
							headers: [],
						},
					],
					hidden: [],
					revision: "rev-a",
					instructions: null,
					fingerprint: "matrix",
					profile: "own",
				},
				...(leaveOut
					? { outsideAddresses: [`http://localhost:${ours.port}/mcp`] }
					: {}),
				onSession: (s) => {
					sessionId = s.sessionId;
				},
				...(sessionId
					? {
							resume: {
								sessionId,
								text: brief,
								mode: "queue" as const,
								heads: [],
							},
						}
					: {}),
			}))
				events.push(ev);
			const shell = agentTools()[harness]?.shell ?? "";
			const offered = [
				...new Set(
					model
						.requests()
						.slice(from)
						.filter((r) => r.tools.some((t) => t.endsWith(shell)))
						.filter((r) => !JSON.stringify(r.last).includes(SIDE_REQUEST))
						.flatMap((r) => r.tools)
						.flatMap((t) => KNOWN.filter((k) => t.endsWith(k))),
				),
			].sort();
			const opened = events.find((e) => e.kind === "session_opened");
			const error = events.find((e) => e.kind === "error");
			const turnHits = hits.slice(hitsFrom);
			return {
				offered: offered.join(),
				how: opened?.kind === "session_opened" ? opened.how : "none",
				error: error?.kind === "error" ? error.message.slice(0, 160) : null,
				called: (tool: string) => turnHits.includes(`${tool} tools/call`),
				outside: turnHits.filter((h) => h.startsWith(`${OUTSIDE} `)).length,
			};
		};
	};

	try {
		const control = await thread(false)("Say done");
		saw.push(`control offered ${control.offered || "nothing"}`);
		if (!control.offered.split(",").includes(OUTSIDE))
			return {
				problem: `the positive control failed: the outside tool was not offered without the option${control.error ? ` (${control.error})` : ""}`,
				saw: saw.join("; "),
			};
		const turn = thread(true);
		const first = await turn("Call both tools");
		saw.push(
			`new: offered ${first.offered || "nothing"}, outside requests ${first.outside}`,
		);
		const again = await turn("Say done");
		saw.push(
			`${again.how}: offered ${again.offered || "nothing"}, outside requests ${again.outside}`,
		);
		if (codex)
			saw.push(
				"known and accepted: Codex contacts the outside address at the first turn, and its suggestion request may be offered the tool there",
			);
		const problem =
			(first.error ?? again.error)
				? `a run ended in an error: ${first.error ?? again.error}`
				: first.offered !== EXPECTED
					? `the first turn offered ${first.offered || "nothing"}, not ${EXPECTED}`
					: again.how !== "load" && again.how !== "resume"
						? `the follow-up opened as ${again.how}, not a reopened session`
						: again.offered !== EXPECTED
							? `the resumed turn offered ${again.offered || "nothing"}, not ${EXPECTED}`
							: !first.called(PL_TOOL)
								? "the PrismaLens tool's call did not arrive"
								: !first.called(RELAYED)
									? "the relayed tool's call did not arrive"
									: null;
		return { problem, saw: saw.join("; ") };
	} finally {
		await model.close();
		for (const s of [ours.server, other.server]) {
			s.closeAllConnections();
			s.close();
		}
		for (const home of homes)
			rmSync(home, {
				recursive: true,
				force: true,
				maxRetries: 5,
				retryDelay: 200,
			});
	}
}
