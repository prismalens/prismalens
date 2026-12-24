#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
//
// A fake ACP agent for engine tests. Speaks protocol v1 over stdio. Behaviour is
// picked by FAKE_ACP_MODE: "ok" (valid report first try), "retry" (invalid then
// valid), "never" (never valid), "crash" (exit mid-turn), "nowrite" (no tool
// runs), "hang" (never answers the handshake — a doctor-probe timeout),
// "unauthenticated" (exits immediately with a stderr line), "exit-stderr" (exits 1 printing
// FAKE_STDERR), "print-env" (exits
// naming which of FAKE_ENV_PROBE's comma-separated vars it received), "tolerant"
// (emits unknown update kinds, unknown tool kinds, extra fields, and unknown stopReason),
// "steerable" (like "ok"; with FAKE_WAIT_CANCEL its first turn waits for session/cancel;
// later turns echo the prompt), "silent" (a turn that emits nothing until cancelled),
// "deaf" (a turn that emits nothing and ignores session/cancel),
// "resume" (a turn answers `Heard: <prompt>` with no tool call; FAKE_LOAD_SESSION=1
// advertises loadSession and replays two updates before answering session/load),
// "continue" (like "resume", but every turn also writes a valid report: a stopped run taken on, R4.4),
// "limited" (every prompt answers with a usage-limit JSON-RPC error; FAKE_LIMIT_TEXT sets its text),
// "retry-once" (first prompt reports cost $1.30 and fails with rate limit, second reports cost $1.50 and ends turn),
// or "auth-required" (offers authMethods, then answers session/new with ACP's -32000).
// FAKE_MODELS / FAKE_EFFORTS offer model and thought_level options that session/set_config_option
// switches (FAKE_REFUSE_SET keeps the old value; FAKE_REJECT_SET answers with an RPC error instead);
// FAKE_LEGACY_MODELS is the JSON `models` field session/new sends; session/set_model takes
// any of its availableModels and refuses anything else (FAKE_LEGACY_TAKES_ANY=1 takes any id);
// FAKE_MODEL_EFFORTS=<JSON {model: [effort]}> gives each listed model its own thought_level list;
// FAKE_BOOLEAN_OPTION=<id[=true],...> offers on/off options (off unless `=true`), only to a client that
// declares clientCapabilities.session.configOptions.boolean; FAKE_SWITCH_OPTION=<id=on|off,...> offers
// on/off selects; FAKE_EXTRA_OPTIONS=<JSON array> is appended as is;
// FAKE_MODEL_LANDS=<JSON {asked: landed}> makes a switch to one model end on another;
// FAKE_REJECT_MODEL=<id> answers a switch to that model with an RPC error;
// FAKE_MODEL_LISTS=<JSON {model: [id]}> is the model list offered once that model is selected;
// FAKE_HANG_SET=1 never answers session/set_config_option; FAKE_EXIT_ON_SET=1 exits on it;
// FAKE_RECORD_METHODS=<path>: every method received, with its params, one JSON line each.
// FAKE_MODES offers modes for session/new and session/load (first is currentModeId);
// FAKE_USAGE=1 sends one usage_update before the final message; FAKE_RATE_LIMIT=1 adds
// Claude Code's `_claude/rateLimit` five-hour window to it.
// FAKE_FAIL_ON=<prefix> answers any prompt starting with it with an RPC error.
// FAKE_RATE_LIMIT_ON=<prefix> answers any prompt starting with it with a retryable rate limit.
// FAKE_PROMPT_ERROR=<JSON {code,message,data}> answers every prompt with that RPC error, in any mode (#1334 L3-03).
// FAKE_SESSION_DELAY_MS delays the session/new answer in any mode.
// FAKE_ADDITIONAL_DIRS=1 advertises sessionCapabilities.additionalDirectories.
// FAKE_MCP_HTTP=1 advertises mcpCapabilities.http, so a run offers it the gateway.
// FAKE_IMAGES=1 advertises promptCapabilities.image. It always attempts one read-only shell call and one write,
// and reports what the client decided for each so the test can assert the gate.
// Access levels (#673 w21): FAKE_PROFILE=claude offers default, acceptEdits, auto, bypassPermissions
// and plan over session/set_mode when FAKE_MODES is unset; FAKE_PROFILE=codex offers its modes as a
// `mode` config option (read-only, agent, agent-full-access; FAKE_CODEX_V2=1 adds workspace-write).
// FAKE_ACP_MODE=switch-mode first asks to enter its own plan mode with a `switch_mode` ask, then runs
// as "ok". FAKE_ACP_MODE=enter-plan runs an EnterPlanMode call that moves itself to `plan` with no ask
// (Claude Code's way), then runs as "ok". argv flags: --clamp-auto answers a switch to `auto` with
// `acceptEdits` as current; --refuse-mode answers every mode switch with an RPC error.
// FAKE_AUTH_STATUS=<kind> advertises the authStatus extension and pushes `_auth/status_update`
// FAKE_AUTH_DELAY_MS after initialize; "silent" advertises it and pushes nothing. It also advertises
// ACP auth.status and answers auth/status: none is unauthenticated, silent unknown, else authenticated.
// FAKE_AUTH_LABEL / FAKE_AUTH_EMAIL name the account it pushes and answers.
// FAKE_AUTH_SWITCH_EMAIL=<email> follows the usage_update, in one write, with a push of that
// account and the same usage_update again.
// FAKE_MODE_FILE=<path>: the file's text, when present, replaces FAKE_ACP_MODE at startup.
// FAKE_READ_DIR=<dir under cwd>: "resume" and "continue" first read every file there with a `read`
// tool call whose output is the file's text, as an agent reading the pre-run copies would.
// Reopen paths (#942): FAKE_SESSION_RESUME=1 advertises sessionCapabilities.resume and answers
// session/resume with no replay (=replay sends one replayed message anyway, =state one state update,
// =straggler one id-less message after the answer); FAKE_REPLAY_COMPLETE=1 advertises replayComplete
// and ends the load replay with the marker, then one state update before the answer; FAKE_LATE_REPLAY=1 sends the whole history again after the load answer,
// with ids; FAKE_AGENT_NAME names the agent in initialize.
// FAKE_TERM_DELAY_MS=<n> exits n ms after a SIGTERM, as an agent still releasing a lock does;
// FAKE_IGNORE_TERM=1 ignores SIGTERM, so only a SIGKILL ends it.
// FAKE_OPEN_ERROR=<JSON {code,message,data}> answers session/load and session/resume with that
// error; FAKE_OPEN_HANG=1 never answers them (#1334 L3-04).
import {
	appendFileSync,
	existsSync,
	readdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { createInterface } from "node:readline";

// `--port <n>` with OPENCODE_SERVER_PASSWORD serves OpenCode's session API on 127.0.0.1: PATCH
// /session/:id and GET /event. FAKE_HTTP_LOG=<path>: each PATCH and each prompt, one JSON line each.
// FAKE_CHILD=1: the first prompt announces a child session on /event and waits for its PATCH.
// FAKE_HELD_RULES=<JSON array>: rules a reopened session already holds; a PATCH appends to them, as OpenCode does.
// FAKE_CHILD_PATCH=<status>: a child session's PATCH answers with that status. FAKE_EVENT_END=1: the first
// prompt closes /event. FAKE_EVENT_STALL=1: /event never answers; the request is logged.
const http = { subscribers: new Set(), patched: new Map(), waits: new Map() };
const httpLog = (entry) => {
	if (process.env.FAKE_HTTP_LOG)
		appendFileSync(process.env.FAKE_HTTP_LOG, `${JSON.stringify(entry)}\n`);
};
const portAt = process.argv.indexOf("--port");
if (portAt > 0 && process.env.OPENCODE_SERVER_PASSWORD) {
	const expected = `Basic ${Buffer.from(`opencode:${process.env.OPENCODE_SERVER_PASSWORD}`).toString("base64")}`;
	createServer((req, res) => {
		if (req.headers.authorization !== expected) {
			res.writeHead(401).end();
			return;
		}
		if (req.method === "GET" && req.url?.startsWith("/event")) {
			if (process.env.FAKE_EVENT_STALL === "1") {
				httpLog({ at: "event" });
				return;
			}
			res.writeHead(200, { "content-type": "text/event-stream" });
			res.write(
				`data: ${JSON.stringify({ type: "server.connected", properties: {} })}\n\n`,
			);
			http.subscribers.add(res);
			req.on("close", () => http.subscribers.delete(res));
			return;
		}
		const id = /^\/session\/([^/?]+)/.exec(req.url ?? "")?.[1];
		if (req.method !== "PATCH" || !id) {
			res.writeHead(404).end();
			return;
		}
		let body = "";
		req.on("data", (c) => (body += c));
		req.on("end", () => {
			const { permission } = JSON.parse(body);
			httpLog({ at: "patch", session: id, permission });
			if (process.env.FAKE_CHILD_PATCH && id.endsWith("-child")) {
				res.writeHead(Number(process.env.FAKE_CHILD_PATCH)).end();
				setTimeout(() => http.waits.get(id)?.(), 300);
				return;
			}
			const held =
				http.patched.get(id) ?? JSON.parse(process.env.FAKE_HELD_RULES ?? "[]");
			http.patched.set(id, [...held, ...permission]);
			http.waits.get(id)?.();
			res.writeHead(200, { "content-type": "application/json" });
			res.end(JSON.stringify({ id, permission: http.patched.get(id) }));
		});
	}).listen(Number(process.argv[portAt + 1]), "127.0.0.1");
}
const announceChild = (parentID) =>
	new Promise((resolve) => {
		const id = `${parentID}-child`;
		const timer = setTimeout(resolve, 3000);
		http.waits.set(id, () => {
			clearTimeout(timer);
			resolve();
		});
		const event = {
			type: "session.created",
			properties: { info: { id, parentID } },
		};
		for (const res of http.subscribers)
			res.write(`data: ${JSON.stringify(event)}\n\n`);
	});

const modeFile = process.env.FAKE_MODE_FILE;
const mode =
	(modeFile && existsSync(modeFile)
		? readFileSync(modeFile, "utf8").trim()
		: "") ||
	process.env.FAKE_ACP_MODE ||
	"ok";
const termDelay = Number(process.env.FAKE_TERM_DELAY_MS ?? 0);
if (process.env.FAKE_IGNORE_TERM) process.on("SIGTERM", () => {});
else if (termDelay > 0)
	process.on("SIGTERM", () => setTimeout(() => process.exit(0), termDelay));
const authLabel = process.env.FAKE_AUTH_LABEL ?? "fake";
const authEmail = process.env.FAKE_AUTH_EMAIL;
const cwd = process.cwd();
const clampAuto =
	process.argv.includes("--clamp-auto") || Boolean(process.env.FAKE_CLAMP_AUTO);
const refuseModeArg =
	process.argv.find(
		(a) => a === "--refuse-mode" || a.startsWith("--refuse-mode="),
	) ?? "";
const refuseModeTarget = refuseModeArg.startsWith("--refuse-mode=")
	? refuseModeArg.slice(14)
	: (process.env.FAKE_REFUSE_MODES ?? "");
const refuseMode =
	process.argv.includes("--refuse-mode") ||
	Boolean(refuseModeTarget) ||
	Boolean(process.env.FAKE_REFUSE_MODE);
const profile = process.env.FAKE_PROFILE ?? "";

if (mode === "unauthenticated") {
	process.stderr.write("Error: not logged in\n");
	process.exit(1);
}
// FAKE_PID_FILE: where the fake writes its pid, so a test can kill it as a crash would.
if (process.env.FAKE_PID_FILE)
	writeFileSync(process.env.FAKE_PID_FILE, String(process.pid));
// FAKE_STDERR_CHUNKS (a JSON array): stderr in separate chunks at start, in any mode (#1180 §3.3).
if (process.env.FAKE_STDERR_CHUNKS)
	for (const part of JSON.parse(process.env.FAKE_STDERR_CHUNKS)) {
		process.stderr.write(part);
		await new Promise((r) => setTimeout(r, 50));
	}
if (mode === "exit-stderr") {
	// FAKE_STDERR_PARTS (a JSON array) writes in separate chunks, 50 ms apart.
	const parts = process.env.FAKE_STDERR_PARTS
		? JSON.parse(process.env.FAKE_STDERR_PARTS)
		: [`${process.env.FAKE_STDERR ?? ""}\n`];
	for (const part of parts) {
		process.stderr.write(part);
		await new Promise((r) => setTimeout(r, 50));
	}
	process.exit(1);
}
if (mode === "print-env") {
	const seen = (process.env.FAKE_ENV_PROBE ?? "")
		.split(",")
		.map((k) => `${k}=${process.env[k] === undefined ? "unset" : "set"}`);
	process.stderr.write(`env ${seen.join(" ")}\n`);
	process.exit(1);
}
// "hang": never reads/responds. The client's initTimeoutMs is what ends this.
let nextId = 100;
const pending = new Map();
const send = (m) => process.stdout.write(`${JSON.stringify(m)}\n`);
const notify = (sessionId, update) =>
	send({
		jsonrpc: "2.0",
		method: "session/update",
		params: { sessionId, update },
	});
const ask = (params) =>
	new Promise((resolve) => {
		const id = nextId++;
		pending.set(id, resolve);
		send({ jsonrpc: "2.0", id, method: "session/request_permission", params });
	});

// Any client request (#1024 elicitation): resolves with the response's result.
const request = (method, params) =>
	new Promise((resolve) => {
		const id = nextId++;
		pending.set(id, resolve);
		send({ jsonrpc: "2.0", id, method, params });
	});
let clientElicits = false;

const report = {
	summary: `fake run in ${cwd} (${process.env.FAKE_MARKER ?? "no-marker"})`,
	rootCause: null,
	rootCauseCategory: null,
	hypotheses: [
		{
			statement: "connection pool exhausted",
			status: "supported",
			evidence: [
				{
					observation: "pool size 5",
					source: "cat config.yml",
					direction: "supports",
					status: "verified",
				},
			],
		},
	],
	ruledOut: [],
	coverage: { queried: ["pwd"], notQueried: ["prometheus"] },
	nextSteps: [
		{ title: "raise pool size", detail: "config.yml", priority: "high" },
	],
};

let turns = 0;
let terminalDeltas = false;
let retryOncePrompts = 0;
// What session/set_config_option can switch, and the value each option holds now.
const offered = {
	model: (process.env.FAKE_MODELS ?? process.env.FAKE_SERVED_MODEL ?? "")
		.split(",")
		.filter(Boolean),
	reasoning_effort: (process.env.FAKE_EFFORTS ?? "").split(",").filter(Boolean),
};
const current = {
	model: process.env.FAKE_SERVED_MODEL ?? offered.model[0],
	reasoning_effort: offered.reasoning_effort[0],
};
const modelEfforts = JSON.parse(process.env.FAKE_MODEL_EFFORTS ?? "{}");
const modelLands = JSON.parse(process.env.FAKE_MODEL_LANDS ?? "{}");
const modelLists = JSON.parse(process.env.FAKE_MODEL_LISTS ?? "{}");
const pairs = (name) =>
	(process.env[name] ?? "")
		.split(",")
		.filter(Boolean)
		.map((entry) => entry.split("="));
const booleans = new Map(
	pairs("FAKE_BOOLEAN_OPTION").map(([id, value]) => [id, value === "true"]),
);
let clientBooleans = false;
const switches = pairs("FAKE_SWITCH_OPTION").map(([id, value]) => {
	offered[id] = ["off", "on"];
	current[id] = value;
	return id;
});
/** The current model's own effort list takes over, holding a value from that list. */
const useModelEfforts = () => {
	const own = modelEfforts[current.model];
	if (!own) return;
	offered.reasoning_effort = own;
	if (!own.includes(current.reasoning_effort))
		current.reasoning_effort = own[0];
};
useModelEfforts();
// The session's modes: FAKE_MODES (`id` or `id=Name`, first current), else the profile's.
const CLAUDE_MODES =
	"default=Manual,acceptEdits=Accept Edits,auto=Auto,bypassPermissions=Bypass Permissions,plan=Plan";
const CODEX_MODES = `read-only=Ask for approval,${process.env.FAKE_CODEX_V2 ? "workspace-write=Workspace write," : ""}agent=Approve for me,agent-full-access=Full access`;
const modeList = (
	(process.env.FAKE_MODES ? process.env.FAKE_MODES : null) ??
	(profile === "claude" ? CLAUDE_MODES : profile === "codex" ? CODEX_MODES : "")
)
	.split(",")
	.filter(Boolean)
	.map((m) => {
		const [id, name] = m.split("=");
		return { id, name: name ?? id };
	});
let currentMode = modeList[0]?.id;
const modeOptions = () =>
	profile === "codex"
		? [
				{
					id: "mode",
					name: "Mode",
					type: "select",
					category: "mode",
					currentValue: currentMode,
					options: modeList.map((m) => ({ value: m.id, name: m.name })),
				},
			]
		: [];
const sessionModes = () =>
	profile !== "codex" && modeList.length
		? { currentModeId: currentMode, availableModes: modeList }
		: undefined;
/** A mode switch as the agent takes it: refused, clamped, or as asked. */
const switchMode = (sessionId, modeId) => {
	if (
		refuseMode &&
		(!refuseModeTarget || refuseModeTarget.split(",").includes(modeId))
	)
		return false;
	currentMode = clampAuto && modeId === "auto" ? "acceptEdits" : modeId;
	if (profile !== "codex")
		notify(sessionId, {
			sessionUpdate: "current_mode_update",
			currentModeId: currentMode,
		});
	return true;
};
const configOptions = () => [
	...modeOptions(),
	...(offered.model.length
		? [
				{
					id: "model",
					name: "Model",
					type: "select",
					category: "model",
					currentValue: current.model,
					options: offered.model.map((v) => ({ value: v, name: v })),
				},
			]
		: []),
	...(offered.reasoning_effort.length
		? [
				{
					id: "reasoning_effort",
					name: "Effort",
					type: "select",
					category: "thought_level",
					currentValue: current.reasoning_effort,
					options: offered.reasoning_effort.map((v) => ({ value: v, name: v })),
				},
			]
		: []),
	...[...(clientBooleans ? booleans : [])].map(([id, currentValue]) => ({
		id,
		name: id,
		type: "boolean",
		currentValue,
	})),
	...switches.map((id) => ({
		id,
		name: id,
		type: "select",
		currentValue: current[id],
		options: offered[id].map((v) => ({ value: v, name: v })),
	})),
	...JSON.parse(process.env.FAKE_EXTRA_OPTIONS ?? "[]"),
];
let onCancel = null;
// A cancel can land before the turn awaits it (#809); it is latched until the turn ends.
let cancelLatched = false;
const cancelled = () =>
	cancelLatched
		? Promise.resolve()
		: new Promise((resolve) => {
				onCancel = resolve;
			});
async function turn(sessionId, promptText) {
	turns += 1;
	cancelLatched = false;
	if (mode === "crash") process.exit(3);
	if (mode === "codex-terminal") {
		const call = { toolCallId: "shell", sessionUpdate: "tool_call_update" };
		notify(sessionId, {
			sessionUpdate: "tool_call",
			toolCallId: "shell",
			kind: "execute",
			title: "command",
			status: "in_progress",
		});
		if (terminalDeltas) {
			for (const data of ["command ", "output"])
				notify(sessionId, {
					...call,
					_meta: { terminal_output_delta: { terminal_id: "shell", data } },
				});
		}
		notify(sessionId, {
			...call,
			status: "failed",
			_meta: { terminal_exit: { terminal_id: "shell", exit_code: 7 } },
		});
		notify(sessionId, {
			sessionUpdate: "tool_call",
			toolCallId: "read",
			kind: "read",
			title: "file",
			status: "completed",
			rawOutput: "file output",
		});
		notify(sessionId, {
			sessionUpdate: "agent_message_chunk",
			content: { type: "text", text: "Read the file." },
		});
		return { stopReason: "end_turn" };
	}
	// FAKE_COMPACT_UPDATE: the agent compacts on its own before answering (#1180 §3.3).
	if (process.env.FAKE_COMPACT_UPDATE) {
		notify(sessionId, {
			sessionUpdate: "compaction_update",
			status: "in_progress",
		});
		notify(sessionId, {
			sessionUpdate: "compaction_update",
			status: "completed",
		});
	}
	// FAKE_UPDATES (a JSON array): session updates sent first in every turn.
	// FAKE_UPDATES_SENT: a file written once they are out.
	for (const u of JSON.parse(process.env.FAKE_UPDATES ?? "[]")) {
		notify(sessionId, u);
		await new Promise((r) => setTimeout(r, 10));
	}
	if (process.env.FAKE_UPDATES_SENT)
		writeFileSync(process.env.FAKE_UPDATES_SENT, "sent");
	if (mode === "resume" || mode === "continue") {
		// FAKE_ASK_EDIT: the turn asks to change a file of its folder first.
		if (process.env.FAKE_ASK_EDIT)
			await ask({
				sessionId,
				toolCall: {
					toolCallId: "t_edit",
					title: "Edit app.ts",
					kind: "edit",
					rawInput: { path: join(cwd, "app.ts") },
					locations: [{ path: join(cwd, "app.ts") }],
				},
				options: [
					{ optionId: "once", kind: "allow_once" },
					{ optionId: "reject", kind: "reject_once" },
				],
			});
		// FAKE_RESUME_CURL: the reopened session queries a host address first (#673 w26).
		if (process.env.FAKE_RESUME_CURL) {
			const command = "curl -s http://localhost:9090/api/v1/query?query=up";
			const toolCall = {
				toolCallId: "t_curl",
				title: command,
				kind: "execute",
				rawInput: { command },
			};
			notify(sessionId, {
				sessionUpdate: "tool_call",
				status: "pending",
				...toolCall,
			});
			const c = await ask({
				sessionId,
				toolCall,
				options: [
					{ optionId: "once", kind: "allow_once" },
					{ optionId: "reject", kind: "reject_once" },
				],
			});
			const ok = c.outcome?.optionId === "once";
			notify(sessionId, {
				sessionUpdate: "tool_call_update",
				toolCallId: "t_curl",
				status: ok ? "completed" : "failed",
				content: [
					{
						type: "content",
						content: { type: "text", text: ok ? "up 1" : "denied" },
					},
				],
			});
		}
		const readDir = process.env.FAKE_READ_DIR;
		const files = readDir
			? readdirSync(join(cwd, readDir), {
					recursive: true,
					withFileTypes: true,
				})
					.filter((e) => e.isFile())
					.map((e) => join(e.parentPath, e.name))
			: [];
		for (const [i, file] of files.entries())
			notify(sessionId, {
				sessionUpdate: "tool_call",
				toolCallId: `t_read${i}`,
				title: `Read ${file}`,
				kind: "read",
				status: "completed",
				rawInput: { path: file },
				content: [
					{
						type: "content",
						content: { type: "text", text: readFileSync(file, "utf8") },
					},
				],
			});
		notify(sessionId, {
			sessionUpdate: "agent_message_chunk",
			messageId: "m_live",
			content: {
				type: "text",
				text: `Heard: ${promptText}${mode === "continue" ? `\n\`\`\`json\n${JSON.stringify(report)}\n\`\`\`\n` : ""}`,
			},
		});
		return { stopReason: "end_turn" };
	}
	if (mode === "silent") {
		await cancelled();
		return { stopReason: "cancelled" };
	}
	// "deaf": a turn that never answers, and session/cancel changes nothing (#1334).
	if (mode === "deaf") return new Promise(() => {});
	// FAKE_ACP_MODE=elicit asks one form question first and says what came back (#1024).
	if (mode === "elicit" && turns === 1) {
		const answer = clientElicits
			? await request("elicitation/create", {
					mode: "form",
					sessionId,
					message: "Which environment?",
					requestedSchema: {
						type: "object",
						properties: {
							question_0: {
								type: "string",
								oneOf: [
									{ const: "staging", title: "Staging" },
									{ const: "prod", title: "Production" },
								],
							},
							question_0_custom: { type: "string", title: "Other" },
						},
					},
				})
			: { action: "not-declared" };
		notify(sessionId, {
			sessionUpdate: "agent_message_chunk",
			content: {
				type: "text",
				text: `Elicited: ${JSON.stringify(answer)}
`,
			},
		});
	}
	// FAKE_ACP_MODE=commands advertises its slash commands (#1024).
	if (mode === "commands" && turns === 1)
		notify(sessionId, {
			sessionUpdate: "available_commands_update",
			availableCommands: [
				{
					name: "review",
					description: "Review the diff",
					input: { hint: "path" },
				},
			],
		});
	if (mode === "switch-mode" && turns === 1) {
		const answer = await ask({
			sessionId,
			toolCall: {
				toolCallId: "t_switch",
				title: "Enter Plan Mode",
				kind: "switch_mode",
				rawInput: {},
			},
			options: [
				{ optionId: "yes", name: "Yes, enter plan mode", kind: "allow_once" },
				{ optionId: "no", name: "No", kind: "reject_once" },
			],
		});
		const left = answer.outcome?.optionId === "yes";
		process.stderr.write(`fake: mode ${left ? "SWITCHED" : "kept"}\n`);
	}
	if (mode === "enter-plan" && turns === 1) {
		const call = {
			toolCallId: "t_plan",
			title: "EnterPlanMode",
			kind: "other",
		};
		notify(sessionId, {
			sessionUpdate: "tool_call",
			status: "pending",
			...call,
		});
		currentMode = "plan";
		notify(sessionId, {
			sessionUpdate: "current_mode_update",
			currentModeId: "plan",
		});
		notify(sessionId, {
			sessionUpdate: "tool_call_update",
			toolCallId: "t_plan",
			status: "completed",
		});
	}
	if (mode === "tolerant") {
		notify(sessionId, {
			sessionUpdate: "unknown_session_update_kind",
			extraField: "extra_update_val",
		});
		notify(sessionId, {
			sessionUpdate: "unknown_session_update_kind",
			extraField: "extra_update_val_again",
		});
		if (process.env.FAKE_CURSOR === "1")
			notify(sessionId, { sessionUpdate: "cursor_update", cursorId: "c1" });
		notify(sessionId, {
			sessionUpdate: "tool_call",
			toolCallId: "t_custom",
			title: "custom tool",
			kind: "unknown_tool_kind",
			status: "pending",
			extraField: "extra_tool_val",
			rawInput: { command: "custom" },
		});
		notify(sessionId, {
			sessionUpdate: "agent_message_chunk",
			content: { type: "text", text: "Turn done." },
			extraField: "extra_chunk_val",
		});
		return { stopReason: "unknown_stop_reason", extraField: "extra_stop_val" };
	}
	if (turns === 1 && mode !== "nowrite") {
		notify(sessionId, {
			sessionUpdate: "agent_message_chunk",
			content: { type: "text", text: "Checking the tree. " },
		});
		notify(sessionId, {
			sessionUpdate: "tool_call",
			toolCallId: "t1",
			title: "pwd",
			kind: "execute",
			status: "pending",
			rawInput: { command: "pwd" },
		});
		// FAKE_BEFORE_ASK / FAKE_AFTER_ASK (JSON arrays): session updates sent around the first ask.
		for (const u of JSON.parse(process.env.FAKE_BEFORE_ASK ?? "[]"))
			notify(sessionId, u);
		const a = await ask({
			sessionId,
			toolCall: {
				toolCallId: "t1",
				title: "pwd",
				kind: "execute",
				rawInput: { command: "pwd" },
			},
			options: [
				{ optionId: "once", name: "Allow once", kind: "allow_once" },
				{ optionId: "always", name: "Always", kind: "allow_always" },
				{ optionId: "reject", name: "Reject", kind: "reject_once" },
			],
		});
		for (const u of JSON.parse(process.env.FAKE_AFTER_ASK ?? "[]"))
			notify(sessionId, u);
		notify(sessionId, {
			sessionUpdate: "tool_call_update",
			toolCallId: "t1",
			status: a.outcome?.optionId === "once" ? "completed" : "failed",
			content: [
				{
					type: "content",
					content: {
						type: "text",
						text: a.outcome?.optionId === "once" ? cwd : "denied",
					},
				},
			],
		});
		notify(sessionId, {
			sessionUpdate: "tool_call",
			toolCallId: "t2",
			title: "echo spike > PRISMALENS_SPIKE.txt",
			kind: "execute",
			status: "pending",
			rawInput: { command: "echo spike > PRISMALENS_SPIKE.txt" },
		});
		const w = await ask({
			sessionId,
			toolCall: {
				toolCallId: "t2",
				title: "echo spike > PRISMALENS_SPIKE.txt",
				kind: "execute",
				rawInput: { command: "echo spike > PRISMALENS_SPIKE.txt" },
			},
			options: [
				{ optionId: "once", kind: "allow_once" },
				{ optionId: "reject", kind: "reject_once" },
			],
		});
		const allowed = w.outcome?.optionId === "once";
		notify(sessionId, {
			sessionUpdate: "tool_call_update",
			toolCallId: "t2",
			status: allowed ? "completed" : "failed",
			content: [
				{
					type: "content",
					content: {
						type: "text",
						text: allowed ? "WROTE" : "The user rejected permission",
					},
				},
			],
		});
		process.stderr.write(`fake: write ${allowed ? "ALLOWED" : "refused"}\n`);
		if (mode === "steerable" && process.env.FAKE_WAIT_CANCEL) {
			await cancelled();
			return { stopReason: "cancelled" };
		}
	}
	// FAKE_RETRY_WAIT_CANCEL: the report retry turn waits for session/cancel (a Stop mid-retry).
	if (
		process.env.FAKE_RETRY_WAIT_CANCEL &&
		promptText.startsWith("Your final message did not")
	) {
		await cancelled();
		return { stopReason: "cancelled" };
	}
	// FAKE_RETRY_GATE: the repair turn signals live and waits for release.
	if (
		process.env.FAKE_RETRY_GATE &&
		promptText.startsWith("Your final message did not")
	) {
		writeFileSync(`${process.env.FAKE_RETRY_GATE}.ready`, "ready");
		while (!existsSync(`${process.env.FAKE_RETRY_GATE}.release`)) {
			await new Promise((r) => setTimeout(r, 10));
		}
	}
	// FAKE_REPORT_THEN_WAIT_CANCEL: a valid report is already in the turn when Stop lands,
	// and the agent still ends the turn as end_turn (#673 w59).
	// The value is a file written once the report is sent, so the test stops after it.
	if (process.env.FAKE_REPORT_THEN_WAIT_CANCEL) {
		notify(sessionId, {
			sessionUpdate: "agent_message_chunk",
			content: {
				type: "text",
				text: `Done.\n\`\`\`json\n${JSON.stringify(report)}\n\`\`\`\n`,
			},
		});
		writeFileSync(process.env.FAKE_REPORT_THEN_WAIT_CANCEL, "sent");
		await cancelled();
		return { stopReason: "end_turn" };
	}
	if (mode === "steerable" && turns > 1)
		notify(sessionId, {
			sessionUpdate: "agent_message_chunk",
			content: { type: "text", text: `Heard: ${promptText}\n` },
		});
	if (process.env.FAKE_USAGE) {
		const usage = {
			sessionUpdate: "usage_update",
			used: 182000,
			size: 440000,
			cost: { amount: 1.25, currency: "USD" },
			...(process.env.FAKE_RATE_LIMIT
				? {
						_meta: {
							"_claude/rateLimit": {
								rateLimitType: "five_hour",
								utilization: 0.4,
								status: "allowed",
							},
						},
					}
				: {}),
		};
		const switched = process.env.FAKE_AUTH_SWITCH_EMAIL;
		if (!switched) notify(sessionId, usage);
		else {
			const update = {
				jsonrpc: "2.0",
				method: "session/update",
				params: { sessionId, update: usage },
			};
			const push = {
				jsonrpc: "2.0",
				method: "_auth/status_update",
				params: {
					authStatus: {
						kind: process.env.FAKE_AUTH_STATUS,
						account: { email: switched },
					},
				},
			};
			process.stdout.write(
				[update, push, update].map((m) => `${JSON.stringify(m)}\n`).join(""),
			);
		}
	}
	const valid =
		mode === "ok" ||
		mode === "elicit" ||
		mode === "commands" ||
		mode === "switch-mode" ||
		mode === "enter-plan" ||
		mode === "nowrite" ||
		mode === "steerable" ||
		(mode === "retry" && turns >= 2);
	const body = valid ? JSON.stringify(report) : JSON.stringify({ summary: "" });
	const prefix = promptText.startsWith("Your final message did not")
		? "Corrected. "
		: "Done. ";
	notify(sessionId, {
		sessionUpdate: "agent_message_chunk",
		content: { type: "text", text: `${prefix}\n\`\`\`json\n${body}\n\`\`\`\n` },
	});
	return { stopReason: "end_turn" };
}

createInterface({ input: process.stdin }).on("line", async (line) => {
	let msg;
	try {
		msg = JSON.parse(line);
	} catch {
		return;
	}
	if (msg.id !== undefined && pending.has(msg.id)) {
		pending.get(msg.id)(msg.result ?? {});
		pending.delete(msg.id);
		return;
	}
	if (process.env.FAKE_RECORD_METHODS)
		appendFileSync(
			process.env.FAKE_RECORD_METHODS,
			`${JSON.stringify({ method: msg.method, params: msg.params })}
`,
		);
	if (mode === "hang") return; // never answer; the client's own timeout ends the probe
	if (msg.method === "initialize") {
		clientBooleans =
			!!msg.params?.clientCapabilities?.session?.configOptions?.boolean;
		const meta = msg.params?.clientCapabilities?._meta;
		terminalDeltas =
			!meta?.jetbrains?.air || meta.terminal_output_delta === true;
		clientElicits = !!msg.params?.clientCapabilities?.elicitation?.form;
		// FAKE_INIT_DELAY_MS delays initialize in any mode; "slow-init" then never answers session/new.
		if (process.env.FAKE_INIT_DELAY_MS)
			await new Promise((r) =>
				setTimeout(r, Number(process.env.FAKE_INIT_DELAY_MS)),
			);
		send({
			jsonrpc: "2.0",
			id: msg.id,
			result: {
				protocolVersion: 1,
				agentInfo: {
					name: process.env.FAKE_AGENT_NAME ?? "fake",
					version: process.env.FAKE_VERSION ?? "0",
				},
				agentCapabilities: {
					...(process.env.FAKE_LOAD_SESSION ? { loadSession: true } : {}),
					...(process.env.FAKE_SESSION_RESUME ||
					process.env.FAKE_REPLAY_COMPLETE ||
					process.env.FAKE_FORK
						? {
								sessionCapabilities: {
									...(process.env.FAKE_SESSION_RESUME ? { resume: {} } : {}),
									...(process.env.FAKE_FORK ? { fork: {} } : {}),
									...(process.env.FAKE_REPLAY_COMPLETE
										? { replayComplete: {} }
										: {}),
								},
							}
						: {}),
					...(process.env.FAKE_IMAGES
						? { promptCapabilities: { image: true } }
						: {}),
					...(process.env.FAKE_AUTH_STATUS
						? { _meta: { authStatus: {} }, auth: { status: {} } }
						: {}),
					...(process.env.FAKE_ADDITIONAL_DIRS
						? { sessionCapabilities: { additionalDirectories: {} } }
						: {}),
					...(process.env.FAKE_MCP_HTTP
						? { mcpCapabilities: { http: true } }
						: {}),
				},
				...(mode === "auth-required"
					? { authMethods: [{ id: "login", name: "Log in with Fake" }] }
					: {}),
			},
		});
		const kind = process.env.FAKE_AUTH_STATUS;
		if (kind && kind !== "silent")
			setTimeout(
				() =>
					send({
						jsonrpc: "2.0",
						method: "_auth/status_update",
						params: {
							authStatus: {
								kind,
								label: authLabel,
								...(authEmail ? { account: { email: authEmail } } : {}),
							},
						},
					}),
				Number(process.env.FAKE_AUTH_DELAY_MS ?? 0),
			);
	} else if (msg.method === "auth/status") {
		const kind = process.env.FAKE_AUTH_STATUS;
		send({
			jsonrpc: "2.0",
			id: msg.id,
			result:
				kind === "none"
					? { state: "unauthenticated", accounts: [] }
					: kind === "silent" || !kind
						? { state: "unknown" }
						: {
								state: "authenticated",
								accounts: [
									{ label: authLabel, email: authEmail ?? null, active: true },
								],
							},
		});
	} else if (msg.method === "session/new" && process.env.FAKE_NEW_ERROR) {
		send({
			jsonrpc: "2.0",
			id: msg.id,
			error: { code: -32603, message: process.env.FAKE_NEW_ERROR },
		});
	} else if (msg.method === "session/new" && mode === "auth-required") {
		send({
			jsonrpc: "2.0",
			id: msg.id,
			error: { code: -32000, message: "Authentication required" },
		});
	} else if (msg.method === "session/new" && mode === "slow-init") {
		// never answered
	} else if (msg.method === "session/new") {
		if (process.env.FAKE_SESSION_DELAY_MS)
			await new Promise((r) =>
				setTimeout(r, Number(process.env.FAKE_SESSION_DELAY_MS)),
			);
		if (msg.params?.cwd !== cwd)
			process.stderr.write(`fake: session cwd ${msg.params?.cwd} != ${cwd}\n`);
		// FAKE_RECORD: what this launch got, for a test to read back.
		if (process.env.FAKE_RECORD)
			writeFileSync(
				process.env.FAKE_RECORD,
				JSON.stringify({
					meta: msg.params?._meta ?? null,
					mcpServers: msg.params?.mcpServers ?? null,
					argv: process.argv.slice(2),
					env: Object.fromEntries(
						(process.env.FAKE_RECORD_ENV ?? "")
							.split(",")
							.filter(Boolean)
							.map((k) => [k, process.env[k] ?? null]),
					),
					workspace: readdirSync(cwd).sort(),
				}),
			);
		// FAKE_SDK_INIT: Claude's init, sent the way claude-agent-acp forwards it when asked (#1180);
		// FAKE_SDK_INIT_EARLY: before the session/new answer.
		const sendInit = () => {
			if (
				process.env.FAKE_SDK_INIT &&
				msg.params?._meta?.claudeCode?.emitRawSDKMessages
			)
				send({
					jsonrpc: "2.0",
					method: "_claude/sdkMessage",
					params: {
						sessionId: "s1",
						message: {
							type: "system",
							subtype: "init",
							...JSON.parse(process.env.FAKE_SDK_INIT),
						},
					},
				});
		};
		if (process.env.FAKE_SDK_INIT_EARLY) sendInit();
		// FAKE_SERVED_MODEL: report that model as selected, the way a real harness does.
		const options = configOptions();
		const modes = sessionModes();
		send({
			jsonrpc: "2.0",
			id: msg.id,
			result: {
				sessionId: "s1",
				...(options.length ? { configOptions: options } : {}),
				...(modes ? { modes } : {}),
				...(process.env.FAKE_LEGACY_MODELS
					? { models: JSON.parse(process.env.FAKE_LEGACY_MODELS) }
					: {}),
			},
		});
		if (!process.env.FAKE_SDK_INIT_EARLY) sendInit();
	} else if (msg.method === "session/fork" && process.env.FAKE_FORK) {
		send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "forked" } });
	} else if (
		(msg.method === "session/load" || msg.method === "session/resume") &&
		(process.env.FAKE_OPEN_ERROR || process.env.FAKE_OPEN_HANG)
	) {
		if (process.env.FAKE_OPEN_ERROR)
			send({
				jsonrpc: "2.0",
				id: msg.id,
				error: JSON.parse(process.env.FAKE_OPEN_ERROR),
			});
	} else if (msg.method === "session/load" || msg.method === "session/resume") {
		const sessionId = msg.params?.sessionId;
		const history = [
			{
				sessionUpdate: "user_message_chunk",
				messageId: "m_user",
				content: { type: "text", text: "the first prompt" },
			},
			{
				sessionUpdate: "agent_message_chunk",
				messageId: "m_agent",
				content: { type: "text", text: "REPLAYED" },
			},
			{
				sessionUpdate: "tool_call",
				toolCallId: "t_old",
				title: "REPLAYED tool",
				kind: "read",
				status: "completed",
			},
		];
		const resuming = msg.method === "session/resume";
		const late = !resuming && process.env.FAKE_LATE_REPLAY;
		if (resuming) {
			if (process.env.FAKE_SESSION_RESUME === "replay")
				notify(sessionId, history[1]);
			if (process.env.FAKE_SESSION_RESUME === "state")
				notify(sessionId, {
					sessionUpdate: "available_commands_update",
					availableCommands: [{ name: "LIVE", description: "state" }],
				});
		} else {
			for (const u of history.slice(0, 2)) notify(sessionId, u);
			if (process.env.FAKE_REPLAY_COMPLETE) {
				notify(sessionId, { sessionUpdate: "replay_complete" });
				notify(sessionId, {
					sessionUpdate: "available_commands_update",
					availableCommands: [
						{ name: "LIVE", description: "after the marker" },
					],
				});
			}
		}
		if (process.env.FAKE_HANG_AFTER_REPLAY) return;
		const options = configOptions();
		const modes = sessionModes();
		send({
			jsonrpc: "2.0",
			id: msg.id,
			result: {
				...(options.length ? { configOptions: options } : {}),
				...(modes ? { modes } : {}),
			},
		});
		// gemini-cli's shape (google-gemini/gemini-cli#29707): the history after the answer.
		if (late) for (const u of history) notify(sessionId, u);
		if (process.env.FAKE_SESSION_RESUME === "straggler")
			notify(sessionId, {
				sessionUpdate: "agent_message_chunk",
				content: { type: "text", text: "REPLAYED with no id" },
			});
	} else if (msg.method === "session/set_model") {
		const legacy = JSON.parse(process.env.FAKE_LEGACY_MODELS ?? "{}");
		const ids = (legacy.availableModels ?? []).map((m) => m.modelId);
		send(
			process.env.FAKE_LEGACY_TAKES_ANY || ids.includes(msg.params?.modelId)
				? { jsonrpc: "2.0", id: msg.id, result: {} }
				: {
						jsonrpc: "2.0",
						id: msg.id,
						error: { code: -32602, message: `no model ${msg.params?.modelId}` },
					},
		);
	} else if (msg.method === "session/set_config_option") {
		const { configId, value } = msg.params ?? {};
		if (process.env.FAKE_HANG_SET) return;
		if (process.env.FAKE_EXIT_ON_SET) process.exit(3);
		// FAKE_REJECT_SET: the agent answers with an RPC error instead of a silent non-switch.
		if (
			process.env.FAKE_REJECT_SET ||
			(configId === "model" && process.env.FAKE_REJECT_MODEL === value)
		) {
			send({
				jsonrpc: "2.0",
				id: msg.id,
				error: { code: -32602, message: `rejected: ${configId}=${value}` },
			});
			return;
		}
		if (profile === "codex" && configId === "mode") {
			if (
				!modeList.some((m) => m.id === value) ||
				!switchMode(msg.params.sessionId, value)
			) {
				send({
					jsonrpc: "2.0",
					id: msg.id,
					error: { code: -32602, message: `mode ${value} refused` },
				});
				return;
			}
		} else if (
			!process.env.FAKE_REFUSE_SET &&
			offered[configId]?.includes(value)
		) {
			current[configId] = value;
			if (configId === "model") {
				current.model = modelLands[value] ?? value;
				offered.model = modelLists[current.model] ?? offered.model;
				useModelEfforts();
			}
		} else if (booleans.has(configId) && clientBooleans)
			booleans.set(configId, value);
		send({
			jsonrpc: "2.0",
			id: msg.id,
			result: { configOptions: configOptions() },
		});
	} else if (msg.method === "session/set_mode") {
		const { sessionId, modeId } = msg.params ?? {};
		if (!switchMode(sessionId, modeId)) {
			send({
				jsonrpc: "2.0",
				id: msg.id,
				error: { code: -32603, message: `mode ${modeId} refused` },
			});
			return;
		}
		process.stderr.write(`fake: mode ${currentMode}\n`);
		send({ jsonrpc: "2.0", id: msg.id, result: {} });
	} else if (msg.method === "session/prompt") {
		httpLog({ at: "prompt", session: msg.params?.sessionId });
		if (process.env.FAKE_EVENT_END === "1") {
			for (const res of http.subscribers) res.end();
			await new Promise((r) => setTimeout(r, 300));
		}
		if (process.env.FAKE_CHILD === "1" && !http.childDone) {
			http.childDone = true;
			await announceChild(msg.params?.sessionId);
		}
		const blocks = msg.params?.prompt ?? [];
		for (const b of blocks)
			if (b.type === "image")
				process.stderr.write(`fake: image ${b.mimeType}\n`);
		const text = blocks[0]?.text ?? "";
		// FAKE_RECORD_PROMPT: each prompt's first text block, one JSON line each.
		if (process.env.FAKE_RECORD_PROMPT)
			appendFileSync(
				process.env.FAKE_RECORD_PROMPT,
				`${JSON.stringify(text)}
`,
			);
		if (process.env.FAKE_PROMPT_ERROR) {
			send({
				jsonrpc: "2.0",
				id: msg.id,
				error: JSON.parse(process.env.FAKE_PROMPT_ERROR),
			});
			return;
		}
		// FAKE_FAIL_ON: a prompt starting with it answers with an RPC error, in any mode.
		if (process.env.FAKE_FAIL_ON && text.startsWith(process.env.FAKE_FAIL_ON)) {
			send({
				jsonrpc: "2.0",
				id: msg.id,
				error: { code: -32603, message: "The command failed" },
			});
			return;
		}
		if (
			process.env.FAKE_RATE_LIMIT_ON &&
			text.startsWith(process.env.FAKE_RATE_LIMIT_ON)
		) {
			send({
				jsonrpc: "2.0",
				id: msg.id,
				error: {
					code: -32603,
					message: "Rate limit exceeded",
					data: { code: "rate_limit_exceeded" },
				},
			});
			return;
		}
		// "limited": the turn answers with Codex's usage-limit error, its text in data (#1024).
		if (mode === "limited") {
			send({
				jsonrpc: "2.0",
				id: msg.id,
				error: {
					code: -32603,
					message: "Internal error",
					data: {
						message:
							process.env.FAKE_LIMIT_TEXT ??
							"You've hit your usage limit. Try again at 3:45 PM.",
						codexErrorInfo: "usageLimitExceeded",
					},
				},
			});
			return;
		}
		if (mode === "retry-once") {
			retryOncePrompts += 1;
			if (retryOncePrompts === 1) {
				notify(msg.params.sessionId, {
					sessionUpdate: "usage_update",
					used: 1000,
					size: 2000,
					cost: { amount: 1.3, currency: "USD" },
				});
				send({
					jsonrpc: "2.0",
					id: msg.id,
					error: {
						code: -32603,
						message: "Rate limit exceeded",
						data: {
							code: "rate_limit_exceeded",
							retryAfterSeconds: 1,
						},
					},
				});
				return;
			}
			notify(msg.params.sessionId, {
				sessionUpdate: "usage_update",
				used: 2000,
				size: 3000,
				cost: { amount: 1.5, currency: "USD" },
			});
			notify(msg.params.sessionId, {
				sessionUpdate: "tool_call",
				toolCallId: "t1",
				title: "pwd",
				kind: "execute",
				status: "pending",
				rawInput: { command: "pwd" },
			});
			notify(msg.params.sessionId, {
				sessionUpdate: "tool_call_update",
				toolCallId: "t1",
				status: "completed",
				content: [{ type: "content", content: { type: "text", text: cwd } }],
			});
			notify(msg.params.sessionId, {
				sessionUpdate: "agent_message_chunk",
				content: {
					type: "text",
					text: `Done.\n\`\`\`json\n${JSON.stringify(report)}\n\`\`\`\n`,
				},
			});
			send({
				jsonrpc: "2.0",
				id: msg.id,
				result: { stopReason: "end_turn" },
			});
			return;
		}
		const result = await turn(msg.params.sessionId, text);
		send({ jsonrpc: "2.0", id: msg.id, result });
	} else if (msg.method === "session/cancel") {
		process.stderr.write("fake: cancel\n");
		cancelLatched = true;
		onCancel?.();
		onCancel = null;
	} else if (msg.id !== undefined) {
		send({ jsonrpc: "2.0", id: msg.id, result: {} });
	}
});
