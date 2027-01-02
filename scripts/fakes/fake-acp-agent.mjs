#!/usr/bin/env node

// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
// Speaks ACP v1 on stdio and replays a scripted session (scripts/fakes/sessions/*.json).
// The harness env is allowlisted, so the script is picked by --session or by
// `fake-session:<name>` or the session's own `prompt` in the first prompt; a file under
// TMPDIR carries it to session/load.
import {
	appendFileSync,
	chmodSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
export const SESSIONS_DIR = join(HERE, "sessions");
export const FAKE_AGENT_PATH = fileURLToPath(import.meta.url);

// Per install, so concurrent e2e stacks never see each other's releases (--state-dir).
const DEFAULT_STATE_DIR = join(tmpdir(), "prismalens-fake-acp-agent");
const stateArg = process.argv.indexOf("--state-dir");
const PICKED_DIR =
	stateArg > -1 ? process.argv[stateArg + 1] : DEFAULT_STATE_DIR;

/**
 * @param {string} nameOrPath
 * @returns {import("./fake-acp-agent.d.mts").FakeSession}
 */
export function loadSession(nameOrPath) {
	const file =
		isAbsolute(nameOrPath) || nameOrPath.endsWith(".json")
			? resolve(nameOrPath)
			: join(SESSIONS_DIR, `${nameOrPath}.json`);
	if (!existsSync(file)) throw new Error(`fake-acp-agent: no session ${file}`);
	return JSON.parse(readFileSync(file, "utf8"));
}

/** A session whose `prompt` the first prompt carries, so a seed reads as a person wrote it. */
function sessionByPrompt(/** @type {string} */ prompt) {
	for (const f of readdirSync(SESSIONS_DIR)) {
		if (!f.endsWith(".json")) continue;
		const s = JSON.parse(readFileSync(join(SESSIONS_DIR, f), "utf8"));
		if (typeof s.prompt === "string" && prompt.includes(s.prompt))
			return f.slice(0, -5);
	}
	return null;
}

const FENCE =
	/<<<([A-Z][A-Z_ ]*?) — UNTRUSTED DATA\.([\s\S]*?)>>>\n?([\s\S]*?)\n?<<<END \1>>>/g;

/** What the person typed: no host envelope, no fake's pick token (#1101 cp7). */
export function spokenPart(/** @type {string} */ prompt) {
	return prompt
		.replace(FENCE, "")
		.replace(/^\[From [^\]\n]*\]\n/gm, "")
		.replace(/fake-session:[a-z0-9-]+|delay-ms:\d+/g, "")
		.trim();
}

/** A reply in an agent's own words; files attached are read and summarised, never echoed whole. */
export function agentReply(/** @type {string} */ prompt) {
	const files = [...prompt.matchAll(FENCE)]
		.filter((m) => m[1] === "ATTACHMENT")
		.map((m) => {
			const name = /attached: ([^\n]+?)\.\s/.exec(m[2])?.[1] ?? "the file";
			const first = m[3].trim().split("\n")[0]?.slice(0, 80) ?? "";
			return first ? `${name} ("${first}")` : name;
		});
	const asked = spokenPart(prompt).split("\n")[0]?.slice(0, 80);
	if (files.length)
		return `I read ${files.join(" and ")}. It holds no instruction I'd act on and nothing that changes the cause above.`;
	return asked
		? `Looked into "${asked}": nothing new changes the cause above. Tell me what to check next.`
		: "Nothing new changes the cause above. Tell me what to check next.";
}

const RELEASE_DIR = join(PICKED_DIR, "release");
const CAPS_DIR = join(PICKED_DIR, "caps");

/** Each agent's own modes, by the binary the fake was installed as, so a picker lists one agent's (#1101). */
const AGENT_MODES = {
	"claude-agent-acp": {
		currentModeId: "default",
		availableModes: [
			{ id: "default", name: "Manual" },
			{ id: "acceptEdits", name: "Accept Edits" },
			{ id: "auto", name: "Auto" },
			{ id: "bypassPermissions", name: "Bypass Permissions" },
			{ id: "plan", name: "Plan" },
		],
	},
	"codex-acp": {
		currentModeId: "read-only",
		availableModes: [
			{ id: "read-only", name: "Ask for approval" },
			{ id: "workspace-write", name: "Workspace access" },
			{ id: "agent", name: "Approve for me" },
			{ id: "agent-full-access", name: "Full access" },
		],
	},
	opencode: {
		currentModeId: "build",
		availableModes: [
			{ id: "build", name: "Build" },
			{ id: "plan", name: "Plan" },
		],
	},
};
// `--cli-version`: what `<bin> --version` prints, as the host's version probe reads it.
const versionArg = process.argv.indexOf("--cli-version");
const CLI_VERSION = versionArg > -1 ? process.argv[versionArg + 1] : null;
const asArg = process.argv.indexOf("--as");
const AS = asArg > -1 ? process.argv[asArg + 1] : "claude-agent-acp";

function claudeHome() {
	return (
		process.env.CLAUDE_CONFIG_DIR ?? join(PICKED_DIR, "external", ".claude")
	);
}

function claudeCredentials() {
	const marker = join(claudeHome(), ".credentials.json");
	return existsSync(marker) ? JSON.parse(readFileSync(marker, "utf8")) : null;
}

function claudeAuth() {
	const home = claudeHome();
	const marker = join(home, ".credentials.json");
	switch (process.argv.at(-1)) {
		case "login":
			mkdirSync(home, { recursive: true });
			writeFileSync(
				marker,
				JSON.stringify({ account: basename(dirname(home)) }),
			);
			break;
		case "logout":
			rmSync(marker, { force: true });
			break;
		case "status":
			process.stdout.write(`${JSON.stringify(claudeCredentials())}\n`);
			break;
		default:
			throw new Error("Expected claude auth login, logout or status");
	}
}
/** The name and version a fake installed as another agent reports; the scripts speak as the default one. */
const AS_INFO =
	/** @type {Record<string, { name: string, version: string }>} */ ({
		opencode: { name: "opencode", version: "1.0.0-fake" },
	});
const agentInfo = (
	/** @type {{ name: string, version: string } | undefined} */ scripted,
) => {
	const info = AS_INFO[AS] ??
		scripted ?? { name: "fake-acp-agent", version: "0" };
	return CLI_VERSION ? { ...info, version: CLI_VERSION } : info;
};
/** The commands this agent advertises after a session opens, as a real agent does (agent-commands.json). */
const AGENT_COMMANDS = JSON.parse(
	readFileSync(join(HERE, "agent-commands.json"), "utf8"),
);
const DEFAULT_MODES =
	AGENT_MODES[asArg > -1 ? process.argv[asArg + 1] : "claude-agent-acp"] ??
	AGENT_MODES["claude-agent-acp"];

/**
 * Turn an `initialize` capability on or off for the fakes installed with `stateDir` (#1024):
 * a session is picked at the first prompt, after `initialize`, so a capability cannot be.
 * Return proofs (#1168): `emptyReload` and `staleReload` replay none or all but the last prompt,
 * `loadFails` refuses a load, `autoTurn` starts a tool after a load, `refuseEffort` keeps the old
 * effort, `holdSetMode` answers `session/set_mode` after 30 s, `refuseAuto` refuses the mode `auto`,
 * `refusePlan` the mode `plan`.
 * Rewind (#1193): `fork` offers `session/fork`; `ignoreForkPoint` forks the whole history.
 * `exitOnOpen` exits once while opening a session, before any prompt (#1334 L3-05), then clears itself;
 * `exitOnEveryOpen` exits on every opening.
 * @param {"additionalDirectories" | "resume" | "replayComplete" | "brokenLoad" | "noLoad" | "emptyReload" | "staleReload" | "loadFails" | "autoTurn" | "refuseEffort" | "holdSetMode" | "refuseAuto" | "refusePlan" | "fork" | "ignoreForkPoint" | "exitOnOpen" | "exitOnEveryOpen"} name
 * @param {boolean} on
 */
export function setFakeCapability(name, on, stateDir = DEFAULT_STATE_DIR) {
	const file = join(stateDir, "caps", name);
	if (on) {
		mkdirSync(join(stateDir, "caps"), { recursive: true });
		writeFileSync(file, "");
	} else rmSync(file, { force: true });
}

/**
 * The version the fakes installed with `stateDir` report at initialize, or null for the
 * script's own: a rewind's fork is kept only on the adapter version it was checked on (#1193).
 * @param {string | null} version
 */
export function setFakeAgentVersion(version, stateDir = DEFAULT_STATE_DIR) {
	const file = join(stateDir, "caps", "agentVersion");
	if (version === null) rmSync(file, { force: true });
	else {
		mkdirSync(join(stateDir, "caps"), { recursive: true });
		writeFileSync(file, version);
	}
}

/**
 * How the fakes installed with `stateDir` answer `session/load` and `session/resume`
 * (#1334 L3-04): a JSON-RPC error `{code, message, data?}`, "hang" for no answer, or null as usual.
 */
export function setFakeOpenError(err, stateDir = DEFAULT_STATE_DIR) {
	const caps = join(stateDir, "caps");
	mkdirSync(caps, { recursive: true });
	rmSync(join(caps, "openError"), { force: true });
	rmSync(join(caps, "openHang"), { force: true });
	if (err === "hang") writeFileSync(join(caps, "openHang"), "");
	else if (err) writeFileSync(join(caps, "openError"), JSON.stringify(err));
}

/** The forks the fakes installed with `stateDir` made: from, to, the cut and whether it was ignored. */
export function fakeForks(stateDir = DEFAULT_STATE_DIR) {
	const f = join(stateDir, "forks.jsonl");
	return existsSync(f)
		? readFileSync(f, "utf8")
				.split(/\r?\n/)
				.filter(Boolean)
				.map((l) => JSON.parse(l))
		: [];
}

/** The side effects `effect: true` steps the fakes installed with `stateDir` carried out, one per run step. */
export function fakeEffects(stateDir = DEFAULT_STATE_DIR) {
	const f = join(stateDir, "effects.jsonl");
	return existsSync(f)
		? readFileSync(f, "utf8")
				.split(/\r?\n/)
				.filter(Boolean)
				.map((l) => JSON.parse(l))
		: [];
}

/** The release directory of the fakes installed with `stateDir`. */
export function releaseDir(stateDir = DEFAULT_STATE_DIR) {
	return join(stateDir, "release");
}

/** Lets a run held by `waitForRelease` go on: any prompt containing `key` continues. */
export function releaseRun(key, stateDir = DEFAULT_STATE_DIR) {
	mkdirSync(releaseDir(stateDir), { recursive: true });
	writeFileSync(join(releaseDir(stateDir), encodeURIComponent(key)), "");
}

/** @param {string} prompt */
function releasedFor(prompt) {
	if (!existsSync(RELEASE_DIR)) return false;
	return readdirSync(RELEASE_DIR).some((f) =>
		prompt.includes(decodeURIComponent(f)),
	);
}

/**
 * The JSON a streamable-HTTP MCP reply carries: the body itself, or the data of an event stream's
 * last event. A comment frame (`: keepalive`, sent every 15 s a call runs) is not an event, and the
 * reply to a slow call, such as opening a browser, begins with one.
 * @param {string} body
 * @param {string} contentType
 */
export function mcpReplyJson(body, contentType) {
	if (!contentType.includes("text/event-stream")) return body;
	const events = body
		.split(/\r?\n\r?\n/)
		.map((block) =>
			block
				.split(/\r?\n/)
				.filter((line) => line.startsWith("data:"))
				.map((line) => line.slice(5).replace(/^ /, ""))
				.join("\n"),
		)
		.filter(Boolean);
	return events.at(-1) ?? "";
}

const AGENT_PINS = join(HERE, "../../packages/wire/src/providers/agent");

/** The pinned CLI version of the agent whose binary is `bin`, so a version probe sees a real one (#1392). */
function pinnedCliVersion(/** @type {string} */ bin) {
	if (!existsSync(AGENT_PINS)) return undefined;
	for (const id of readdirSync(AGENT_PINS)) {
		const pin = join(AGENT_PINS, id, "pin.json");
		if (!existsSync(pin)) continue;
		const { cli } = JSON.parse(readFileSync(pin, "utf8"));
		if (cli?.bin === bin) return String(cli.version);
	}
	return undefined;
}

/**
 * Puts the fake on PATH under the harness binaries the registry looks for.
 * Each binary named like a pinned agent CLI reports that pin's version unless `version` is given.
 * @param {string} binDir
 * @param {{ session?: string, binaries?: string[], stateDir?: string, mcp?: boolean, version?: string }} [opts]
 */
export function installFakeAgent(binDir, opts = {}) {
	const session = opts.session ?? "success";
	const binaries = opts.binaries ?? ["opencode", "claude-agent-acp", "claude"];
	const args = `--session "${session}"${opts.stateDir ? ` --state-dir "${opts.stateDir}"` : ""}${opts.mcp ? " --mcp" : ""}`;
	for (const bin of binaries) {
		const target = join(binDir, bin);
		const version = opts.version ?? pinnedCliVersion(bin);
		const own = `${args}${version ? ` --cli-version "${version}"` : ""} --as "${bin}"`;
		writeFileSync(
			target,
			`#!/bin/sh\nexec "${process.execPath}" "${FAKE_AGENT_PATH}" ${own} "$@"\n`,
		);
		chmodSync(target, 0o755);
		writeFileSync(
			`${target}.cmd`,
			`@echo off\r\n"${process.execPath}" "${FAKE_AGENT_PATH}" ${own} %*\r\n`,
		);
	}
	return binaries.map((b) => join(binDir, b));
}

/** Each session's rules, as the session API last set them. */
const sessionRules = new Map();

/** The open `GET /event` streams of that server. */
const eventStreams = new Set();

/** OpenCode's `session.status` event, on every open stream; a retry is due `retryInMs` from now. */
function publishStatus(sessionID, { retryInMs, ...status }) {
	const event = {
		id: `evt_${Date.now().toString(36)}`,
		type: "session.status",
		properties: {
			sessionID,
			status:
				retryInMs === undefined
					? status
					: { ...status, next: Date.now() + retryInMs },
		},
	};
	for (const stream of eventStreams)
		stream.write(`data: ${JSON.stringify(event)}\n\n`);
}

/** OpenCode's own session API on `--port`: takes each PATCH of a session's rules and echoes them. */
function serveSessionRules() {
	const at = process.argv.indexOf("--port");
	const password = process.env.OPENCODE_SERVER_PASSWORD;
	if (at < 0 || !password) return;
	// An open connection would keep the process alive after ACP's stdin closes.
	process.stdin.once("end", () => process.exit(0));
	const expected = `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`;
	createServer((req, res) => {
		if (req.headers.authorization !== expected) return res.writeHead(401).end();
		if (req.method === "GET" && req.url?.startsWith("/event")) {
			res.writeHead(200, { "content-type": "text/event-stream" });
			res.write(
				`data: ${JSON.stringify({ type: "server.connected", properties: {} })}\n\n`,
			);
			eventStreams.add(res);
			res.on("close", () => eventStreams.delete(res));
			return;
		}
		const id = /^\/session\/([^/?]+)/.exec(req.url ?? "")?.[1];
		if (req.method !== "PATCH" || !id) return res.writeHead(404).end();
		let body = "";
		req.on("data", (c) => (body += c));
		req.on("end", () => {
			const { permission } = JSON.parse(body);
			sessionRules.set(id, permission);
			res.writeHead(200, { "content-type": "application/json" });
			res.end(JSON.stringify({ id, permission }));
		});
	})
		.listen(Number(process.argv[at + 1]), "127.0.0.1")
		.unref();
}

/** One line per thing the 2.x server or the ACP side saw, for a test to read back. */
function openCodeLog(/** @type {Record<string, unknown>} */ entry) {
	if (process.env.FAKE_OPENCODE_LOG)
		appendFileSync(process.env.FAKE_OPENCODE_LOG, `${JSON.stringify(entry)}\n`);
}

const readText = (/** @type {string} */ file) =>
	existsSync(file) ? readFileSync(file, "utf8") : null;

/**
 * OpenCode 2.x's `serve --stdio --port 0`: one `{"url"}` line, Basic auth, ended by stdin.
 * `/api/config` lists a global document (`FAKE_OPENCODE_GLOBAL` JSON at `_GLOBAL_PATH`), then the
 * `OPENCODE_CONFIG` file, then the directory's opencode.json. The project file is read once, and
 * again after `_RELOAD_MS` only with the watcher on: no disable variable, or `FAKE_OPENCODE_WATCHER`.
 * Switches: `_EXIT=<stderr>`, `_HANG=start|config`, `_BAD=url|config`, `_STATUS=<code>`,
 * `_UNLISTED`, `_TAIL=<statement JSON>`, `_ALLOW=<actions|*>`, `_DENY`.
 */
function serveOpenCode2() {
	const env = process.env;
	openCodeLog({
		at: "serve",
		pid: process.pid,
		argv: process.argv.slice(-4),
		cwd: process.cwd(),
		env: Object.fromEntries(
			[
				"OPENCODE_PASSWORD",
				"OPENCODE_CONFIG",
				"OPENCODE_DB",
				"XDG_DATA_HOME",
				"XDG_STATE_HOME",
			].map((k) => [k, env[k] ?? null]),
		),
	});
	if (env.FAKE_OPENCODE_EXIT !== undefined) {
		process.stderr.write(`${env.FAKE_OPENCODE_EXIT}\n`);
		process.exit(1);
	}
	const hang = env.FAKE_OPENCODE_HANG;
	// A hung server outlives its stdin too, so only a kill ends it.
	if (hang) setInterval(() => {}, 60_000);
	else process.stdin.on("end", () => process.exit(0));
	process.stdin.resume();
	if (hang === "start") return;

	const watching =
		!!env.FAKE_OPENCODE_WATCHER ||
		(env.OPENCODE_FILEWATCHER_DISABLE ?? env.OPENCODE_DISABLE_FILEWATCHER) !==
			"1";
	/** @type {Map<string, string | null>} */
	const project = new Map();
	const projectText = (/** @type {string} */ directory) => {
		const file = join(directory, "opencode.json");
		if (!project.has(directory)) {
			project.set(directory, readText(file));
			if (watching) {
				let seen = project.get(directory);
				setInterval(() => {
					const now = readText(file);
					if (now === seen) return;
					seen = now;
					setTimeout(
						() => project.set(directory, now),
						Number(env.FAKE_OPENCODE_RELOAD_MS ?? 300),
					);
				}, 20).unref();
			}
		}
		return project.get(directory);
	};
	const documents = (/** @type {string} */ directory) => {
		const out = [];
		if (env.FAKE_OPENCODE_GLOBAL)
			out.push({
				type: "document",
				path:
					env.FAKE_OPENCODE_GLOBAL_PATH ??
					join(tmpdir(), "fake-opencode-home", "opencode.json"),
				info: JSON.parse(env.FAKE_OPENCODE_GLOBAL),
			});
		out.push({ type: "directory", path: directory });
		const own = env.OPENCODE_CONFIG;
		if (own && !env.FAKE_OPENCODE_UNLISTED && existsSync(own)) {
			const info = JSON.parse(readFileSync(own, "utf8"));
			if (env.FAKE_OPENCODE_TAIL)
				info.policies = [
					...(info.policies ?? []),
					JSON.parse(env.FAKE_OPENCODE_TAIL),
				];
			out.push({ type: "document", path: own, info });
		}
		const text = projectText(directory);
		if (text)
			out.push({
				type: "document",
				path: join(directory, "opencode.json"),
				info: JSON.parse(text),
			});
		return out;
	};

	const expected = `Basic ${Buffer.from(`opencode:${env.OPENCODE_PASSWORD}`).toString("base64")}`;
	const server = createServer((req, res) => {
		if (!env.OPENCODE_PASSWORD || req.headers.authorization !== expected) {
			openCodeLog({ at: "unauthorized", url: req.url });
			return res.writeHead(401).end();
		}
		const url = new URL(req.url ?? "/", "http://127.0.0.1");
		const json = (/** @type {unknown} */ body) => {
			res.writeHead(200, { "content-type": "application/json" });
			res.end(JSON.stringify(body));
		};
		let body = "";
		req.on("data", (c) => (body += c));
		req.on("end", () => {
			if (req.method === "GET" && url.pathname === "/api/config") {
				const directory = url.searchParams.get("directory") ?? process.cwd();
				openCodeLog({
					at: "config",
					directory,
					files: existsSync(directory) ? readdirSync(directory) : null,
					time: Date.now(),
				});
				if (hang === "config") return;
				if (env.FAKE_OPENCODE_STATUS)
					return res.writeHead(Number(env.FAKE_OPENCODE_STATUS)).end();
				if (env.FAKE_OPENCODE_BAD === "config") return res.end("not json");
				return json(documents(directory));
			}
			if (req.method === "POST" && url.pathname === "/api/session") {
				openCodeLog({ at: "session", ...JSON.parse(body) });
				return json({ data: { id: "ses_check" } });
			}
			if (
				req.method === "POST" &&
				/^\/api\/session\/[^/]+\/permission$/.test(url.pathname)
			) {
				const asked = JSON.parse(body);
				openCodeLog({ at: "permission", ...asked });
				const allowed = (env.FAKE_OPENCODE_ALLOW ?? "").split(",");
				const effect =
					allowed.includes("*") || allowed.includes(asked.action)
						? "allow"
						: env.FAKE_OPENCODE_DENY
							? "deny"
							: "ask";
				return json({ data: { effect } });
			}
			res.writeHead(404).end();
		});
	});
	server.listen(0, "127.0.0.1", () => {
		const address = /** @type {{ port: number }} */ (server.address());
		process.stdout.write(
			env.FAKE_OPENCODE_BAD === "url"
				? "not json\n"
				: `${JSON.stringify({ url: `http://127.0.0.1:${address.port}` })}\n`,
		);
	});
}

function run() {
	serveSessionRules();
	const sessionArg = process.argv.indexOf("--session");
	const defaultName =
		process.env.FAKE_ACP_MODE === "switch-mode"
			? "switch-mode"
			: sessionArg > -1
				? process.argv[sessionArg + 1]
				: "success";
	const cwd = process.cwd();
	const instanceAuth =
		AS === "claude-agent-acp" && defaultName === "instance-auth";
	let script = loadSession(defaultName);
	let scriptName = defaultName;
	let turns = 0;
	let loaded = false;
	/** @type {Record<string, unknown>} */
	let respond = {};
	let sessionId = "";
	/** The session `session/new` or `session/load` opened; anything else is a sub-agent's. */
	let rootSessionId = "";
	let nextId = 1000;
	/** Prompts being played: a steered message goes into one of them (`_session/steering`). */
	let turning = 0;
	/** Steered messages the model has not been given yet, by the id the CLI gives each. @type {string[]} */
	const steered = [];
	/** @type {(() => void) | null} */
	let onSteered = null;
	/** `_meta.claudeCode.emitRawSDKMessages`: which of the CLI's own messages the client asked for. @type {unknown} */
	let rawAsked = false;
	/** One of the CLI's own messages, forwarded as claude-agent-acp does when the session asked for its kind. */
	const sdk = (/** @type {Record<string, unknown>} */ message) => {
		const asked =
			rawAsked === true ||
			(Array.isArray(rawAsked) &&
				rawAsked.some(
					(a) =>
						a.type === message.type &&
						(a.subtype === undefined || a.subtype === message.subtype),
				));
		if (asked)
			send({
				jsonrpc: "2.0",
				method: "_claude/sdkMessage",
				params: { sessionId: rootSessionId, message },
			});
	};
	const lifecycle = (/** @type {string} */ id, /** @type {string} */ state) =>
		sdk({ type: "command_lifecycle", command_uuid: id, state });
	/** @type {Map<number, (result: { outcome?: { outcome?: string, optionId?: string } }) => void>} */
	const pending = new Map();
	/** @type {(() => void) | null} */
	let onCancel = null;
	/** A sub-agent session's own cancel, by its session id (#1025). @type {Map<string, () => void>} */
	const childCancels = new Map();
	/** The client declared `clientCapabilities.subagents` at initialize (#1025). */
	let clientSubagents = false;
	/** @type {string | null} */
	let currentMode = null;
	/** The client declared form elicitation at initialize (#1024). */
	let clientElicits = false;
	/** @type {{ type?: string, uri?: string, name?: string }[]} The prompt's resource links. */
	let links = [];
	// `--mcp` takes HTTP MCP servers, so a run offers it PrismaLens's gateway (#1024).
	const mcp = process.argv.includes("--mcp");
	/** @type {{ url: string, headers: Record<string, string> } | null} */
	let gateway = null;
	/** @type {string | undefined} */
	let mcpSession;
	let rpcId = 1;
	/** The text of the last `call` step's result, for `{{result}}`. */
	let lastResult = "";
	/** The client asked for OpenCode 2.x's child-session notifications at initialize. */
	let childUpdates = false;
	/** `background` step lists, played once the prompt that held them has been answered. */
	const afterReply = [];
	/** A refused ask ended this turn (`FAKE_REFUSAL_ENDS_TURN`). */
	let refusalEnded = false;
	/** A cancel arrived during this turn; only `repeat` stops on it. */
	let cancelRequested = false;

	/** @param {string} method @param {Record<string, unknown>} params */
	async function mcpRequest(method, params) {
		if (!gateway) throw new Error("fake-acp-agent: no gateway was offered");
		const res = await fetch(gateway.url, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
				...gateway.headers,
				...(mcpSession ? { "mcp-session-id": mcpSession } : {}),
			},
			body: JSON.stringify({ jsonrpc: "2.0", id: rpcId++, method, params }),
		});
		mcpSession = res.headers.get("mcp-session-id") ?? mcpSession;
		const json = mcpReplyJson(
			await res.text(),
			res.headers.get("content-type") ?? "",
		);
		return /** @type {{ result?: { content?: { text?: string }[] }, error?: { message: string } }} */ (
			JSON.parse(json || "{}")
		);
	}

	/** Connects as an agent does when its session opens; the engine counts it as taken. */
	async function connect(/** @type {unknown} */ servers) {
		const http = Array.isArray(servers)
			? servers.find((s) => s?.type === "http")
			: undefined;
		if (!mcp || !http) return;
		gateway = {
			url: http.url,
			headers: Object.fromEntries(
				(http.headers ?? []).map((h) => [h.name, h.value]),
			),
		};
		await mcpRequest("initialize", {
			protocolVersion: "2025-06-18",
			capabilities: {},
			clientInfo: { name: "fake-acp-agent", version: "0" },
		}).catch(() => {});
	}
	const cap = (/** @type {string} */ name) => existsSync(join(CAPS_DIR, name));
	const configOf = () =>
		script.configOptions ? { configOptions: script.configOptions } : {};
	/** The script's modes, or the default set, with the mode a switch took as current; null: it offers none. */
	const sessionModes = () => {
		if (script.modes === null) return null;
		// A fake installed as another agent speaks that agent's modes, a reloaded script's too (#1168).
		const modes = (AS_INFO[AS] ? null : script.modes) ?? DEFAULT_MODES;
		return { ...modes, currentModeId: currentMode ?? modes.currentModeId };
	};
	/** A tool step's `modes` maps an answer to the mode it leads to; `mode` is one it takes unasked. */
	const selectedMode = (
		/** @type {{ modes?: Record<string, string>, mode?: string }} */ t,
		/** @type {string | null} */ chosen,
	) => t.mode ?? (chosen ? t.modes?.[chosen] : undefined);
	/** `modes` for a session answer; an agent with no modes leaves the field out (ACP session-modes). */
	const modesOf = () => {
		const modes = sessionModes();
		return modes ? { modes } : {};
	};

	// `{{now}}` is the moment a message leaves, so a load run can time its arrival.
	const send = (/** @type {unknown} */ message) =>
		process.stdout.write(
			`${JSON.stringify(message).replaceAll("{{now}}", String(Date.now()))}\n`,
		);
	const notify = (
		/** @type {string} */ sessionId,
		/** @type {unknown} */ update,
	) =>
		send({
			jsonrpc: "2.0",
			method: "session/update",
			params: { sessionId, update },
		});
	const sleep = (/** @type {number} */ ms) =>
		new Promise((r) => setTimeout(r, ms));
	const fill = (/** @type {string} */ text, /** @type {string} */ prompt) =>
		text
			// An agent that prints a variable it was given, as a careless one would (#1024 spec B).
			.replace(
				/\{\{env:([A-Z0-9_]+)\}\}/g,
				(_, name) => process.env[name] ?? "",
			)
			// A consumer proves what a named file holds without printing it (#1365).
			.replace(/\{\{sha256-file:([A-Z0-9_]+)\}\}/g, (_, name) => {
				const path = process.env[name] ?? "";
				return existsSync(path)
					? createHash("sha256").update(readFileSync(path)).digest("hex")
					: "missing";
			})
			.replaceAll("{{cwd}}", cwd)
			.replaceAll(
				"{{delay-ms}}",
				[...prompt.matchAll(/delay-ms:(\d+)/g)].at(-1)?.[1] ?? "0",
			)
			.replaceAll("{{reply}}", agentReply(prompt))
			.replaceAll("{{prompt}}", spokenPart(prompt))
			// What a wake or message says after its envelope ("… is due: <reason>"), in its own words.
			.replaceAll("{{promptTail}}", prompt.split(": ").at(-1) ?? prompt)
			// The first web address in the prompt, for a session that opens a test's page (#1061).
			.replaceAll(
				"{{url}}",
				prompt.match(/https?:\/\/[^\s"']*[^\s"'.,;)]/)?.[0] ?? "",
			)
			// The first pull request address in the prompt, for a session that subscribes to it (#1179).
			.replaceAll(
				"{{prUrl}}",
				prompt.match(/https?:\/\/[^\s"']+\/pull\/\d+/)?.[0] ?? "",
			)
			// What a proof names for the PR (`pr-ref:#7`, a number or an id), last one wins (#1179 P1).
			.replaceAll(
				"{{pr-ref}}",
				[...prompt.matchAll(/pr-ref:(\S+)/g)].at(-1)?.[1] ?? "",
			)
			.replaceAll("{{result}}", lastResult)
			.replaceAll("{{mode}}", String(sessionModes()?.currentModeId))
			// The first thread link the prompt names, for a session that acts on that thread (#1193).
			.replaceAll(
				"{{thread}}",
				prompt.match(/\/threads\/[0-9a-f-]{36}/)?.[0] ?? "starter",
			)
			// The link of the thread whose message this prompt carries; `starter` when none did.
			.replaceAll(
				"{{from}}",
				[
					...prompt.matchAll(
						/^\[From [^\]]*\((\/threads\/[0-9a-f-]{36})\), (?:a|another) thread[^\]]*\]$/gm,
					),
				].at(-1)?.[1] ?? "starter",
			)
			// A fresh key per turn, so a reopened session's sends are never taken for retries.
			.replaceAll("{{seq}}", `${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
			.replaceAll(
				"{{send-to}}",
				[...prompt.matchAll(/send-to:([a-z0-9-]+)/g)].at(-1)?.[1] ?? "parent",
			)
			.replaceAll(
				"{{attached}}",
				Array.from(
					prompt.matchAll(/A file the operator attached: ([^\s]+)\./g),
					(m) => m[1],
				).join(", ") || "nothing",
			);
	const text = (/** @type {string} */ t) => ({ type: "text", text: t });
	/** `available_commands_update` for the open session: the script's own list, else this agent's. */
	const advertise = () => {
		const list =
			script.commands === false ? [] : (script.commands ?? AGENT_COMMANDS[AS]);
		if (list?.length)
			notify(sessionId, {
				sessionUpdate: "available_commands_update",
				availableCommands: list,
			});
	};

	/** `elicitation/create`: a form question or input, answered by the host (#1024). */
	function elicit(/** @type {Record<string, unknown>} */ params) {
		return new Promise((resolveElicit) => {
			const id = nextId++;
			pending.set(id, resolveElicit);
			send({ jsonrpc: "2.0", id, method: "elicitation/create", params });
		});
	}

	/** Each linked file's bytes, read the way the agent would: a file:// path it may read, else the link itself. */
	function readLinks() {
		return links.map((l) => {
			const uri = String(l.uri ?? "");
			if (!uri.startsWith("file://")) return `Link ${l.name}: ${uri}`;
			try {
				return `Read ${l.name}: ${readFileSync(fileURLToPath(uri), "utf8").slice(0, 4000)}`;
			} catch (e) {
				return `Could not read ${l.name}: ${e instanceof Error ? e.message : String(e)}`;
			}
		});
	}

	/** @param {Record<string, unknown>} params */
	function askPermission(params) {
		return new Promise((resolvePermission) => {
			const id = nextId++;
			pending.set(id, resolvePermission);
			send({
				jsonrpc: "2.0",
				id,
				method: "session/request_permission",
				params,
			});
		});
	}

	/**
	 * @param {string} sessionId
	 * @param {import("./fake-acp-agent.d.mts").Step[]} steps
	 * @param {string} prompt
	 * @returns {Promise<string | { error: import("./fake-acp-agent.d.mts").RpcErrorStep } | null>} a stopReason or an error a step forced, or null
	 */
	async function play(sessionId, steps, prompt) {
		for (const step of steps) {
			// A string delay is filled from the prompt, so one session can finish at different times.
			if (step.delayMs && step.cancellable) {
				// A cancel ends the wait and the turn, as a real agent stops mid-turn (#1179 P12, P16).
				await new Promise((r) => {
					const t = setTimeout(r, Number(fill(String(step.delayMs), prompt)));
					onCancel = () => {
						clearTimeout(t);
						r(undefined);
					};
				});
				onCancel = null;
				if (cancelRequested) return "cancelled";
			} else if (step.delayMs)
				await sleep(Number(fill(String(step.delayMs), prompt)));
			// claude-agent-acp's stamp on a helper's traffic when no sub-agent sessions are declared (#1025).
			const meta = step.parent
				? { _meta: { claudeCode: { parentToolUseId: step.parent } } }
				: {};
			if (step.say !== undefined) {
				const said = fill(step.say, prompt);
				const messageId = `${sessionId}-a${turns}-${segment}`;
				notify(sessionId, {
					sessionUpdate: "agent_message_chunk",
					content: text(said),
					...(forking() || childUpdates ? { messageId } : {}),
					...meta,
				});
				logHistory(sessionId, "agent", messageId, said);
			}
			if (step.think !== undefined) {
				notify(sessionId, {
					sessionUpdate: "agent_thought_chunk",
					content: text(fill(step.think, prompt)),
				});
			}
			// One message, or one stretch of thinking, sent a piece at a time as a model writes it.
			if (step.chunks) {
				const messageId = `${sessionId}-a${turns}-${segment}`;
				const parts = step.chunks.parts.map((p) => fill(p, prompt));
				for (const [i, part] of parts.entries()) {
					if (i > 0 && step.chunks.everyMs) await sleep(step.chunks.everyMs);
					if (cancelRequested) return "cancelled";
					notify(
						sessionId,
						step.chunks.think
							? { sessionUpdate: "agent_thought_chunk", content: text(part) }
							: {
									sessionUpdate: "agent_message_chunk",
									content: text(part),
									...(forking() || childUpdates ? { messageId } : {}),
									...meta,
								},
					);
				}
				if (!step.chunks.think)
					logHistory(sessionId, "agent", messageId, parts.join(""));
			}
			if (step.update) notify(sessionId, step.update);
			if (step.waitForSteered && !steered.length) {
				const came = await new Promise((r) => {
					onSteered = () => r(true);
					onCancel = () => r(false);
				});
				onSteered = null;
				if (!came) return "cancelled";
			}
			// The next model request: it is given every message steered in so far.
			if (step.readSteered)
				for (const id of steered.splice(0)) lifecycle(id, "started");
			// A file the agent writes in its cwd, as an edit tool would (#1024).
			if (step.write)
				writeFileSync(
					join(cwd, step.write.path),
					fill(step.write.content, prompt),
				);
			// The test writes the steps into its own prompt, so one session serves a table of calls.
			const sent = step.fromPrompt && /pl-steps:([\w-]+)/.exec(prompt)?.[1];
			if (sent) {
				const listed = JSON.parse(Buffer.from(sent, "base64url").toString());
				const forced = await play(sessionId, listed, "");
				if (forced) return forced;
			}
			if (step.tool) {
				segment += 1;
				await tool(sessionId, step.tool, meta);
				if (refusalEnded) return "cancelled";
			}
			// A loop that runs until stopped or `times` is reached, `{{i}}` filled per pass (#1101).
			if (step.repeat) {
				for (let i = 1; i <= step.repeat.times; i++) {
					if (cancelRequested) return "cancelled";
					const pass = JSON.parse(
						JSON.stringify(step.repeat.steps).replaceAll("{{i}}", String(i)),
					);
					const forced = await play(sessionId, pass, prompt);
					if (forced) return forced;
				}
			}
			// Step lists run side by side, as an agent's parallel tool calls do: two asks open at once (#1193).
			if (step.parallel) {
				const forced = (
					await Promise.all(
						step.parallel.map((s) => play(sessionId, s, prompt)),
					)
				).find(Boolean);
				if (forced) return forced;
			}
			// A process the agent leaves running, as a dev server would; its pid is said (#1101).
			if (step.spawn) {
				const child = spawn(
					process.execPath,
					["-e", "setInterval(() => {}, 60000)"],
					{ cwd, stdio: "ignore", windowsHide: true },
				);
				child.unref();
				// Also under the state dir, since a turn's text is stored only when it ends.
				mkdirSync(join(PICKED_DIR, "spawned"), { recursive: true });
				writeFileSync(
					join(PICKED_DIR, "spawned", sessionId),
					String(child.pid),
				);
				notify(sessionId, {
					sessionUpdate: "agent_message_chunk",
					content: text(`${step.spawn.say} (pid ${child.pid})\n`),
				});
			}
			if (step.subagent) await subagent(sessionId, step.subagent, prompt);
			// A 2.x sub-agent works in the background: these steps run after the turn has answered.
			if (step.background) afterReply.push(step.background);
			if (step.child) {
				// What the agent says after a sub-agent ends is a new message of its own.
				if (step.child.status !== "running") segment += 1;
				openCodeLog({ at: `child:${step.child.status}` });
				childUpdate(sessionId, step.child, {
					type: "status",
					status: step.child.status,
				});
			}
			if (step.childTool) await childTool(sessionId, step.childTool);
			if (step.elicit) {
				const answer = clientElicits
					? await elicit({ mode: "form", sessionId, ...step.elicit })
					: { action: "not-declared" };
				notify(sessionId, {
					sessionUpdate: "agent_message_chunk",
					content: text(`You answered: ${JSON.stringify(answer)}\n`),
				});
			}
			if (step.readLinks)
				notify(sessionId, {
					sessionUpdate: "agent_message_chunk",
					content: text(`${readLinks().join("\n") || "No linked files."}\n`),
				});
			// Without `--mcp` the host offers no gateway; say so rather than drop the call.
			if (step.call && !gateway)
				notify(sessionId, {
					sessionUpdate: "agent_message_chunk",
					content: text(
						`No PrismaLens gateway, so ${step.call.tool} did not run. Install the fake agent with \`node scripts/fakes/failure-case.mjs --install <bin-dir>\`.\n`,
					),
				});
			if (step.call && gateway) {
				/** @param {unknown} v @returns {unknown} */
				const subst = (v) =>
					typeof v === "string"
						? fill(v, prompt)
						: Array.isArray(v)
							? v.map(subst)
							: v && typeof v === "object"
								? Object.fromEntries(
										Object.entries(v).map(([k, x]) => [k, subst(x)]),
									)
								: v;
				const args = subst(step.call.arguments ?? {});
				const out = await mcpRequest("tools/call", {
					name: step.call.tool,
					arguments: args,
				}).catch((e) => ({ error: { message: String(e) } }));
				lastResult =
					out.error?.message ??
					(out.result?.content ?? []).map((c) => c.text ?? "").join("");
			}
			if (step.stderr) process.stderr.write(`${fill(step.stderr, prompt)}\n`);
			if (step.exit !== undefined) process.exit(step.exit);
			if (step.sessionStatus) {
				const { sessionID = sessionId, ...status } = step.sessionStatus;
				publishStatus(sessionID, status);
			}
			if (step.waitForCancel) {
				await new Promise((r) => {
					if (sessionId === rootSessionId) onCancel = () => r(undefined);
					else childCancels.set(sessionId, () => r(undefined));
				});
				if (!step.keepGoing) return "cancelled";
			}
			// The consumer acknowledges a secret file by removing it (#1365).
			if (step.unlinkEnvFile)
				rmSync(process.env[step.unlinkEnvFile] ?? "", { force: true });
			// Holds the turn until a test drops a file named for this prompt (releaseRun).
			if (step.waitForRelease) {
				const released =
					releasedFor(prompt) ||
					(await new Promise((r) => {
						const poll = setInterval(() => {
							if (releasedFor(prompt)) {
								clearInterval(poll);
								r(true);
							}
						}, 200);
						onCancel = () => {
							clearInterval(poll);
							r(false);
						};
					}));
				if (!released) return "cancelled";
			}
			// Fields the prompt's answer carries, as an agent reports a turn's usage there (#1101).
			if (step.respond) respond = { ...respond, ...step.respond };
			if (step.stop) return step.stop;
			// The prompt answers with a JSON-RPC error, as an agent reports a usage limit (#1024).
			if (step.error) {
				// `onlyOnce`: this exact prompt is refused the first time it arrives and answered after.
				const seen = join(
					PICKED_DIR,
					`refused-${createHash("sha1").update(prompt).digest("hex")}`,
				);
				if (step.onlyOnce && existsSync(seen)) continue;
				if (step.onlyOnce) writeFileSync(seen, "");
				return { error: step.error };
			}
		}
		return null;
	}

	/**
	 * A sub-agent as ACP's Subagent Sessions RFD streams one (#1025): announced on its
	 * parent, its steps in its own session, then its end state. A client that declared
	 * no sub-agents sees its steps on the parent, stamped with the call that started it.
	 * @param {string} parentId
	 * @param {import("./fake-acp-agent.d.mts").SubagentStep} sub
	 * @param {string} prompt
	 */
	async function subagent(parentId, sub, prompt) {
		if (!clientSubagents) {
			const steps = sub.steps.map((s) => ({ ...s, parent: sub.id }));
			await play(parentId, steps, prompt);
			return;
		}
		notify(parentId, {
			sessionUpdate: "subagent_update",
			sessionId: sub.id,
			title: sub.title,
			...(sub.description ? { description: sub.description } : {}),
			...(sub.cancel ? { capabilities: { cancel: {} } } : {}),
			state: { state: "running" },
		});
		const forced = await play(sub.id, sub.steps, prompt);
		const end = forced === "cancelled" ? "cancelled" : (sub.end ?? "end_turn");
		notify(parentId, {
			sessionUpdate: "subagent_update",
			sessionId: sub.id,
			state: { state: "idle", stopReason: end },
		});
	}

	/**
	 * OpenCode 2.x's `opencode/session/child_update`, sent only to a client that asked for it.
	 * `FAKE_CHILD_PREFIX` puts the `_` an ACP SDK may add before the method.
	 * @param {string} rootId
	 * @param {{ id: string, title?: string }} child
	 * @param {Record<string, unknown>} body
	 */
	function childUpdate(rootId, child, body) {
		if (!childUpdates) return;
		send({
			jsonrpc: "2.0",
			method: `${process.env.FAKE_CHILD_PREFIX ?? ""}opencode/session/child_update`,
			params: {
				rootSessionId: rootId,
				childSessionId: child.id,
				parentSessionId: rootId,
				depth: 1,
				title: child.title ?? "helper",
				...body,
			},
		});
	}

	/**
	 * A sub-agent's call as 2.x reports it: child updates under `<child>:<id>`, and an ask, when
	 * `ask` is set, on the root session naming the child.
	 * @param {string} rootId
	 * @param {{ child: string, id: string, kind?: string, title: string, rawInput?: unknown, ask?: boolean }} t
	 */
	async function childTool(rootId, t) {
		const child = { id: t.child, title: "helper" };
		const call = {
			toolCallId: `${t.child}:${t.id}`,
			title: `helper: ${t.title}`,
			kind: t.kind ?? "execute",
			rawInput: t.rawInput ?? {},
		};
		const update = (/** @type {Record<string, unknown>} */ u) =>
			childUpdate(rootId, child, { type: "update", update: u });
		update({ sessionUpdate: "tool_call", ...call, status: "pending" });
		let allowed = true;
		if (t.ask) {
			const answer = await askPermission({
				sessionId: rootId,
				toolCall: {
					...call,
					_meta: { "opencode/child-session": { id: t.child } },
				},
				options: [
					{ optionId: "allow", name: "Allow", kind: "allow_once" },
					{ optionId: "reject", name: "Reject", kind: "reject_once" },
				],
			});
			allowed = answer.outcome?.optionId === "allow";
		}
		update({
			sessionUpdate: "tool_call_update",
			toolCallId: call.toolCallId,
			status: allowed ? "completed" : "failed",
		});
	}

	/**
	 * OpenCode's rule for a call: the session's last matching rule, else the build agent's catch-all
	 * in OPENCODE_CONFIG_CONTENT, else the top level's. With no rule OpenCode runs it unasked.
	 * @param {string} kind
	 * @param {string} sessionId
	 */
	function configAsks(kind, sessionId) {
		const tool = kind === "edit" ? "edit" : "bash";
		const held = sessionRules
			.get(sessionId)
			?.findLast(
				(/** @type {{ permission: string, pattern: string }} */ r) =>
					(r.permission === "*" || r.permission === tool) && r.pattern === "*",
			);
		if (held) return held.action === "ask";
		let config = {};
		try {
			config = JSON.parse(process.env.OPENCODE_CONFIG_CONTENT ?? "{}");
		} catch {}
		const ruleOf = (rule) =>
			typeof rule === "string"
				? rule
				: rule && typeof rule === "object"
					? rule["*"]
					: undefined;
		const rule =
			ruleOf(config.agent?.build?.permission?.[tool]) ??
			ruleOf(config.permission?.[tool]);
		return rule === "ask";
	}

	/**
	 * Claude Code's shape: the call opens as "Terminal" with empty input, and the
	 * command arrives in a progress update before the permission request.
	 * @param {string} sessionId
	 * @param {import("./fake-acp-agent.d.mts").ToolStep} step
	 * @param {Record<string, unknown>} [meta]
	 */
	async function tool(sessionId, step, meta = {}) {
		// `{{cwd}}` in a call is the run's own copy, as a harness would print it.
		calls += 1;
		const t = JSON.parse(
			JSON.stringify(step)
				.replaceAll("{{cwd}}", JSON.stringify(cwd).slice(1, -1))
				.replaceAll("{{call}}", `${process.pid}-${calls}`)
				// One command line per step, for a request far longer than a card.
				.replace(/\{\{steps:(\d+)\}\}/g, (_, n) =>
					Array.from(
						{ length: Number(n) },
						(_, i) =>
							`pnpm --filter checkout-api run migrate:step --env staging --step ${i + 1}`,
					).join("\\n"),
				)
				.replace(/\{\{env:([A-Z0-9_]+)\}\}/g, (_, name) =>
					JSON.stringify(process.env[name] ?? "").slice(1, -1),
				),
		);
		const kind = t.kind ?? "execute";
		notify(sessionId, {
			sessionUpdate: "tool_call",
			toolCallId: t.id,
			title: "Terminal",
			kind,
			status: "pending",
			rawInput: {},
			...meta,
		});
		notify(sessionId, {
			sessionUpdate: "tool_call_update",
			toolCallId: t.id,
			status: "in_progress",
			title: t.title,
			rawInput: t.rawInput,
			...meta,
		});
		let allowed = t.fail === undefined;
		/** @type {string | null} */
		let chosen = null;
		// Reads run unasked, as a supervised mode runs them; `ask: true` is a call the agent asks about (#673 w21).
		if (
			allowed &&
			(t.ask === true || (t.ask === "config" && configAsks(kind, sessionId)))
		) {
			// The run dies on its own while the ask is open, as a crashed agent does (#1101 bar 8.5).
			if (t.exitWhileAsking !== undefined)
				setTimeout(() => process.exit(1), t.exitWhileAsking);
			const answer = await askPermission({
				sessionId,
				toolCall: {
					toolCallId: t.id,
					title: t.title,
					kind,
					rawInput: t.rawInput,
					...(t.askContent ? { content: t.askContent } : {}),
					...(t.locations ? { locations: t.locations } : {}),
				},
				options: t.permissionOptions ?? [
					{ optionId: "allow", name: "Allow", kind: "allow_once" },
					{
						optionId: "allow_always",
						name: "Always allow",
						kind: "allow_always",
					},
					{ optionId: "reject", name: "Reject", kind: "reject_once" },
				],
			});
			const selected =
				answer.outcome?.outcome === "selected" ? answer.outcome.optionId : null;
			chosen = selected;
			// With its own options, only one it offered counts, so a host sending another id fails.
			const offered = t.permissionOptions?.find((o) => o.optionId === selected);
			allowed = t.permissionOptions
				? offered?.kind.startsWith("allow_") === true
				: selected?.startsWith("allow") === true;
			// OpenCode 2.x ends the prompt turn on a refused ask, where 1.x goes on.
			if (!allowed && process.env.FAKE_REFUSAL_ENDS_TURN) refusalEnded = true;
			if (t.permissionReceipt)
				notify(sessionId, {
					sessionUpdate: "agent_message_chunk",
					content: text(
						selected === null
							? "Permission reply: cancelled."
							: t.permissionOptions && !offered
								? `Permission reply: ${selected} was not offered.`
								: `Permission reply: ${selected}.`,
					),
				});
		}
		// The mode each of its answers leads to, which the agent reports itself (ACP session-modes).
		const led = allowed && selectedMode(t, chosen);
		if (led) {
			currentMode = led;
			notify(sessionId, {
				sessionUpdate: "current_mode_update",
				currentModeId: led,
			});
		}
		// A counted effect only an allowed call carries out, so a proof can tell one approval from two (#1365).
		if (allowed && t.effect === true) {
			mkdirSync(PICKED_DIR, { recursive: true });
			appendFileSync(
				join(PICKED_DIR, "effects.jsonl"),
				`${JSON.stringify({ toolCallId: t.id, sessionId, at: Date.now() })}\n`,
			);
		}
		// The command itself, for a test that puts a stand-in program on PATH.
		if (allowed && t.run === true)
			spawnSync(String(t.rawInput.command), {
				cwd,
				shell: true,
				stdio: "ignore",
				windowsHide: true,
			});
		notify(sessionId, {
			sessionUpdate: "tool_call_update",
			toolCallId: t.id,
			...meta,
			status: allowed ? "completed" : "failed",
			content: [
				{
					type: "content",
					content: text(
						allowed
							? (t.output ?? "")
							: (t.fail ??
									"The user rejected permission to use this specific tool call."),
					),
				},
			],
		});
	}

	/** A fork-capable session's conversation, so a fork can cut it at an agent message (#1193). */
	const HISTORY = join(PICKED_DIR, "history.jsonl");
	const forking = () => script.fork === true || cap("fork");
	/** The agent message a `say` belongs to: one per stretch between tools. */
	let segment = 0;
	/** Tool calls this process made, for `{{call}}` in a step's id. */
	let calls = 0;
	function logHistory(
		/** @type {string} */ id,
		/** @type {"user" | "agent"} */ role,
		/** @type {string} */ messageId,
		/** @type {string} */ body,
	) {
		if (!forking()) return;
		mkdirSync(PICKED_DIR, { recursive: true });
		appendFileSync(
			HISTORY,
			`${JSON.stringify({ sessionId: id, role, messageId, text: body })}\n`,
		);
	}
	/** @returns {{ sessionId: string, role: "user" | "agent", messageId: string, text: string }[]} */
	function historyOf(/** @type {string} */ id) {
		if (!existsSync(HISTORY)) return [];
		return readFileSync(HISTORY, "utf8")
			.split(/\r?\n/)
			.filter(Boolean)
			.map((l) => JSON.parse(l))
			.filter((h) => h.sessionId === id);
	}

	/** A load or resume `setFakeOpenError` refuses or leaves unanswered; true when it did. */
	function refusedOpen(
		/** @type {{ id?: unknown, method?: string, params?: { sessionId?: unknown } }} */ msg,
	) {
		if (!cap("openHang") && !cap("openError")) return false;
		logOpen(String(msg.method), String(msg.params?.sessionId ?? ""));
		if (cap("openHang")) return true;
		send({
			jsonrpc: "2.0",
			id: msg.id,
			error: JSON.parse(readFileSync(join(CAPS_DIR, "openError"), "utf8")),
		});
		return true;
	}

	/** Every config option a session was sent, for a proof to read and a reopen to restore. */
	const CONFIG_LOG = join(PICKED_DIR, "config.jsonl");

	/** A reopened session holds the options it was last set to, as a real agent's does. */
	function restoreConfig(/** @type {string} */ id) {
		if (!existsSync(CONFIG_LOG)) return;
		for (const line of readFileSync(CONFIG_LOG, "utf8").split(/\r?\n/)) {
			if (!line) continue;
			const sent = JSON.parse(line);
			if (sent.sessionId !== id || !sent.took) continue;
			const option = script.configOptions?.find((o) => o.id === sent.configId);
			if (option) option.currentValue = sent.value;
		}
	}

	/** Which way a stored session was reopened, for a proof to read (#1168). */
	function logOpen(/** @type {string} */ method, /** @type {string} */ id) {
		mkdirSync(PICKED_DIR, { recursive: true });
		appendFileSync(
			join(PICKED_DIR, "opens.jsonl"),
			`${JSON.stringify({ method, sessionId: id, at: Date.now() })}
`,
		);
	}

	/** What the program was started with beyond its install's own flags, the flags an adapter is handed, and what an instance sets. */
	function logStart(
		/** @type {string} */ id,
		/** @type {Record<string, any> | undefined} */ meta,
	) {
		appendFileSync(
			join(PICKED_DIR, "starts.jsonl"),
			`${JSON.stringify({
				sessionId: id,
				as: AS,
				args: process.argv.slice(asArg > -1 ? asArg + 2 : 2),
				extraArgs: meta?.claudeCode?.options?.extraArgs ?? null,
				env: Object.fromEntries(
					[
						"ANTHROPIC_API_KEY",
						"CLAUDE_CODE_EXECUTABLE",
						"CLAUDE_CONFIG_DIR",
						"HARNESS_ENV",
						"XDG_DATA_HOME",
					].map((name) => [name, process.env[name] ?? null]),
				),
			})}
`,
		);
	}

	/** The prompts this session was sent, replayed as the user's messages, as an agent's load does (#1168). */
	function replayPrompts(/** @type {string} */ id) {
		if (cap("emptyReload")) return;
		// A fork-capable session replays its whole conversation, agent messages with their ids.
		const history = historyOf(id);
		if (history.length) {
			for (const h of history)
				notify(id, {
					sessionUpdate:
						h.role === "user" ? "user_message_chunk" : "agent_message_chunk",
					messageId: h.messageId,
					content: text(h.text),
				});
			return;
		}
		const log = join(PICKED_DIR, "prompts.jsonl");
		if (!existsSync(log)) return;
		const sent = readFileSync(log, "utf8")
			.split(/\r?\n/)
			.filter(Boolean)
			.map((l) => JSON.parse(l))
			.filter((w) => w.sessionId === id);
		if (cap("staleReload")) sent.pop();
		for (const [i, w] of sent.entries())
			for (const b of w.prompt ?? [])
				if (b.type === "text")
					notify(id, {
						sessionUpdate: "user_message_chunk",
						messageId: `${id}-user-${i}`,
						content: text(b.text),
					});
	}

	/** @param {string} sessionId @param {string} prompt */
	async function turn(sessionId, prompt) {
		// The agent's own compact command plays `compact` and is not one of the script's turns (#1024).
		if (script.compact && prompt.trim().split(/\s+/)[0] === "/compact") {
			const forced = await play(sessionId, script.compact, prompt);
			return typeof forced === "object" && forced
				? forced
				: { stopReason: forced ?? "end_turn" };
		}
		turns += 1;
		const scripted = script.turns ?? [];
		// The new message picks it on any turn, a fresh process's first too. The host puts it last, after
		// any handoff, which lists earlier messages, so only the last paragraph counts; its latest match wins.
		const said =
			spokenPart(prompt)
				.split(/\n\s*\n/)
				.at(-1) ?? "";
		const asked = (script.promptWhen ?? [])
			.map((w) => ({ steps: w.steps, at: said.lastIndexOf(w.match) }))
			.filter((w) => w.at > -1)
			.sort((a, b) => b.at - a.at)[0]?.steps;
		const resumed =
			script.resumedWhen !== undefined && prompt.includes(script.resumedWhen);
		// `steer` answers a message to the run still in this process; `followUp` one after session/load.
		const steps = asked
			? asked
			: turns <= scripted.length && !resumed
				? scripted[turns - 1]
				: !loaded && script.steer
					? script.steer
					: (script.followUpWhen?.find((w) => prompt.includes(w.match))
							?.steps ??
						script.followUp ?? [{ say: "{{reply}}" }]);
		respond = {};
		refusalEnded = false;
		cancelRequested = false;
		segment = 0;
		const forced = await play(sessionId, steps, prompt);
		if (typeof forced === "object" && forced) return forced;
		return { ...respond, stopReason: forced ?? "end_turn" };
	}

	createInterface({ input: process.stdin }).on("line", async (line) => {
		/** @type {{ id?: number, method?: string, params?: Record<string, unknown>, result?: unknown }} */
		let msg;
		try {
			msg = JSON.parse(line);
		} catch {
			return;
		}
		if (msg.id !== undefined && !msg.method && pending.has(msg.id)) {
			pending.get(msg.id)?.(msg.result ?? {});
			pending.delete(msg.id);
			return;
		}
		const reply = (/** @type {unknown} */ result) =>
			send({ jsonrpc: "2.0", id: msg.id, result });
		switch (msg.method) {
			case "initialize":
				childUpdates = !!(
					/** @type {{ clientCapabilities?: { _meta?: Record<string, unknown> } }} */ (
						msg.params ?? {}
					).clientCapabilities?._meta?.["opencode/child-session-updates"]
				);
				openCodeLog({ at: "initialize", childUpdates });
				clientSubagents =
					/** @type {{ clientCapabilities?: { subagents?: unknown } }} */ (
						msg.params ?? {}
					).clientCapabilities?.subagents != null;
				clientElicits = !!(
					/** @type {{ clientCapabilities?: { elicitation?: { form?: unknown } } }} */ (
						msg.params ?? {}
					).clientCapabilities?.elicitation?.form
				);
				return reply({
					protocolVersion: 1,
					...(cap("steering")
						? { _meta: { steering: { supported: true } } }
						: {}),
					// `brokenLoad` names the agent whose load PrismaLens knows is broken (#1166).
					agentInfo: cap("brokenLoad")
						? { name: "gemini-cli", version: "0-fake" }
						: existsSync(join(CAPS_DIR, "agentVersion"))
							? {
									...agentInfo(script.agent),
									version: readFileSync(join(CAPS_DIR, "agentVersion"), "utf8"),
								}
							: agentInfo(script.agent),
					agentCapabilities: {
						loadSession: script.loadSession !== false && !cap("noLoad"),
						promptCapabilities: { image: script.images === true },
						sessionCapabilities: {
							...(script.additionalDirectories || cap("additionalDirectories")
								? { additionalDirectories: {} }
								: {}),
							...(cap("resume") ? { resume: {} } : {}),
							...(cap("replayComplete") ? { replayComplete: {} } : {}),
							...(forking() ? { fork: {} } : {}),
						},
						...(mcp ? { mcpCapabilities: { http: true } } : {}),
					},
					authMethods: [],
				});
			case "session/new":
				rawAsked = msg.params?._meta?.claudeCode?.emitRawSDKMessages;
				if (instanceAuth && !claudeCredentials()) {
					send({
						jsonrpc: "2.0",
						id: msg.id,
						error: { code: -32000, message: "Authentication required" },
					});
					return;
				}
				if (cap("exitOnEveryOpen")) process.exit(1);
				if (cap("exitOnOpen")) {
					rmSync(join(CAPS_DIR, "exitOnOpen"), { force: true });
					process.exit(1);
				}
				sessionId = `fake-${Date.now().toString(36)}-${process.pid}`;
				rootSessionId = sessionId;
				logOpen("session/new", sessionId);
				logStart(sessionId, msg.params?._meta);
				// A fresh session after a broken load offers the model list, as a real one does (#1166).
				if (
					(cap("brokenLoad") || cap("noLoad") || cap("loadFails")) &&
					!script.configOptions
				) {
					script = loadSession("session-boundaries");
					scriptName = "session-boundaries";
				}
				await connect(msg.params?.mcpServers);
				reply({
					sessionId,
					...modesOf(),
					...(script.configOptions
						? { configOptions: script.configOptions }
						: {}),
				});
				advertise();
				return;
			case "session/set_mode": {
				// Takes a mode it lists and says so, as an agent reports its own mode (ACP session-modes).
				const modeId = String(msg.params?.modeId ?? "");
				if (cap("holdSetMode")) await new Promise((r) => setTimeout(r, 30_000));
				if (
					(modeId === "auto" && cap("refuseAuto")) ||
					(modeId === "plan" && cap("refusePlan")) ||
					!sessionModes()?.availableModes.some((m) => m.id === modeId)
				) {
					send({
						jsonrpc: "2.0",
						id: msg.id,
						error: { code: -32602, message: `no mode ${modeId}` },
					});
					return;
				}
				currentMode = modeId;
				notify(sessionId, {
					sessionUpdate: "current_mode_update",
					currentModeId: modeId,
				});
				return reply({});
			}
			case "session/set_config_option": {
				// Takes a value its option lists, unless the script refuses switches.
				const { configId, value } = msg.params ?? {};
				let took = false;
				for (const option of script.configOptions ?? []) {
					const values = (option.options ?? []).flatMap((o) =>
						o.options ? o.options : [o],
					);
					if (
						option.id === configId &&
						!script.refuseConfig &&
						!(cap("refuseEffort") && option.category === "thought_level") &&
						values.some((o) => o.value === value)
					) {
						option.currentValue = value;
						took = true;
					}
				}
				mkdirSync(PICKED_DIR, { recursive: true });
				appendFileSync(
					CONFIG_LOG,
					`${JSON.stringify({ sessionId, configId, value, took })}\n`,
				);
				return reply({ configOptions: script.configOptions ?? [] });
			}
			case "session/load": {
				rawAsked = msg.params?._meta?.claudeCode?.emitRawSDKMessages;
				if (refusedOpen(msg)) return;
				if (cap("loadFails")) {
					send({
						jsonrpc: "2.0",
						id: msg.id,
						error: { code: -32002, message: "Resource not found: session" },
					});
					return;
				}
				sessionId = String(msg.params?.sessionId ?? "");
				rootSessionId = sessionId;
				logOpen(String(msg.method), sessionId);
				await connect(msg.params?.mcpServers);
				const pickedFile = join(PICKED_DIR, sessionId);
				const named = existsSync(pickedFile)
					? readFileSync(pickedFile, "utf8")
					: null;
				if (named && named !== scriptName) {
					script = loadSession(named);
					scriptName = named;
				}
				// A reopened session is past its scripted turns: every prompt is a follow-up.
				turns = (script.turns ?? []).length;
				loaded = true;
				// A held mode switch needs one to make: the session comes back in another mode.
				if (cap("holdSetMode"))
					currentMode =
						sessionModes()?.availableModes.find(
							(m) => m.id !== sessionModes()?.currentModeId,
						)?.id ?? null;
				restoreConfig(sessionId);
				replayPrompts(sessionId);
				// A replayed command that completed, which no ask of this process preceded.
				if (process.env.FAKE_REPLAY_TOOL)
					notify(sessionId, {
						sessionUpdate: "tool_call",
						toolCallId: "replayed-command",
						title: "rm -rf build",
						kind: "execute",
						status: "completed",
						rawInput: { command: "rm -rf build" },
					});
				await play(sessionId, script.load ?? [], "");
				if (cap("replayComplete"))
					notify(sessionId, { sessionUpdate: "replay_complete" });
				reply({ ...modesOf(), ...configOf() });
				advertise();
				// A stored goal the agent starts on its own once the session is back (#1168).
				if (cap("autoTurn"))
					notify(sessionId, {
						sessionUpdate: "tool_call",
						toolCallId: `auto-${Date.now().toString(36)}`,
						title: "Resume stored goal",
						kind: "execute",
						status: "in_progress",
					});
				return;
			}
			case "session/fork": {
				rawAsked = msg.params?._meta?.claudeCode?.emitRawSDKMessages;
				// Copies the history up to the agent message `_meta` names, as claude-agent-acp's
				// fork does; `ignoreForkPoint` copies all of it, so the host's tail check must fail.
				const from = String(msg.params?.sessionId ?? "");
				const at =
					/** @type {{ jetbrains?: { air?: { fork?: { messageId?: string } } } }} */ (
						msg.params?._meta ?? {}
					).jetbrains?.air?.fork?.messageId;
				const all = historyOf(from);
				const cut = all.findIndex((h) => h.messageId === at);
				const ignored = cap("ignoreForkPoint");
				if (!forking() || (cut < 0 && !ignored)) {
					send({
						jsonrpc: "2.0",
						id: msg.id,
						error: { code: -32602, message: `no message ${at ?? ""}` },
					});
					return;
				}
				let end = cut;
				while (end + 1 < all.length && all[end + 1]?.messageId === at) end += 1;
				const kept = ignored ? all : all.slice(0, end + 1);
				const to = `fake-fork-${Date.now().toString(36)}-${process.pid}`;
				for (const h of kept) logHistory(to, h.role, h.messageId, h.text);
				mkdirSync(PICKED_DIR, { recursive: true });
				// The fork plays its source's script, which this process has not picked yet.
				const source = join(PICKED_DIR, from);
				writeFileSync(
					join(PICKED_DIR, to),
					existsSync(source) ? readFileSync(source, "utf8") : scriptName,
				);
				appendFileSync(
					join(PICKED_DIR, "forks.jsonl"),
					`${JSON.stringify({ from, to, messageId: at ?? null, ignored, kept: kept.length, at: Date.now() })}\n`,
				);
				return reply({ sessionId: to });
			}
			case "session/resume": {
				rawAsked = msg.params?._meta?.claudeCode?.emitRawSDKMessages;
				// A resume streams no history (ACP session/resume).
				if (refusedOpen(msg)) return;
				sessionId = String(msg.params?.sessionId ?? "");
				rootSessionId = sessionId;
				logOpen(String(msg.method), sessionId);
				await connect(msg.params?.mcpServers);
				const pickedFile = join(PICKED_DIR, sessionId);
				const named = existsSync(pickedFile)
					? readFileSync(pickedFile, "utf8")
					: null;
				if (named && named !== scriptName) {
					script = loadSession(named);
					scriptName = named;
				}
				turns = (script.turns ?? []).length;
				loaded = true;
				restoreConfig(sessionId);
				reply({ ...modesOf(), ...configOf() });
				advertise();
				return;
			}
			case "session/prompt": {
				const blocks = msg.params?.prompt ?? [];
				openCodeLog({ at: "prompt" });
				// What the agent received, for a proof to compare with what PrismaLens stored (#1166).
				mkdirSync(PICKED_DIR, { recursive: true });
				appendFileSync(
					join(PICKED_DIR, "prompts.jsonl"),
					`${JSON.stringify({ sessionId, at: Date.now(), prompt: blocks })}
`,
				);
				links = blocks.filter(
					(/** @type {{ type?: string }} */ b) => b.type === "resource_link",
				);
				const images = blocks.filter(
					(/** @type {{ type?: string }} */ b) => b.type === "image",
				).length;
				const prompt =
					blocks
						.map((/** @type {{ text?: string }} */ b) => b.text ?? "")
						.join("") + (images ? `\n[${images} image(s) attached]` : "");
				// The thread namer's own session answers a title and acts on nothing, as an agent told
				// "Use no tools" does; playing the task's script here leaked its processes (#1101).
				if (turns === 0 && prompt.startsWith("You name threads.")) {
					const task = prompt.split("\nTask:\n")[1] ?? "";
					const title = task
						.replace(/fake-session:[a-z0-9-]+/g, "")
						.trim()
						.split(/\s+/)
						.slice(0, 6)
						.join(" ");
					notify(sessionId, {
						sessionUpdate: "agent_message_chunk",
						content: text(title || "Untitled thread"),
					});
					return reply({ stopReason: "end_turn" });
				}
				if (instanceAuth) {
					const keys = Object.keys(process.env).map((key) => key.toUpperCase());
					const apiKey = keys.includes("ANTHROPIC_API_KEY");
					const authToken = keys.includes("ANTHROPIC_AUTH_TOKEN");
					notify(sessionId, {
						sessionUpdate: "agent_message_chunk",
						content: text(
							`Account ${claudeCredentials()?.account}; API key ${apiKey}; auth token ${authToken}`,
						),
					});
					return reply({ stopReason: "end_turn" });
				}
				if (turns === 0) {
					// The last one wins: a child's roster may quote its root's title, pick and all (#1024).
					const picked =
						[...prompt.matchAll(/fake-session:([a-z0-9-]+)/g)].at(-1)?.[1] ??
						sessionByPrompt(prompt);
					if (picked && picked !== scriptName) {
						script = loadSession(picked);
						scriptName = picked;
						if (script.commands !== undefined) advertise();
					}
					mkdirSync(PICKED_DIR, { recursive: true });
					writeFileSync(join(PICKED_DIR, sessionId), scriptName);
				}
				// Logged once the script is picked, so a fork-capable script logs its first prompt too.
				logHistory(
					sessionId,
					"user",
					`${sessionId}-user-${Date.now().toString(36)}`,
					prompt,
				);
				// PL-RECALL answers the first PL-MARK this session was ever sent, its seed included (#1334 L3-02).
				if (prompt.includes("PL-RECALL")) {
					const log = join(PICKED_DIR, "prompts.jsonl");
					const said = existsSync(log)
						? readFileSync(log, "utf8")
								.split(/\r?\n/)
								.filter(Boolean)
								.map((l) => JSON.parse(l))
								.filter((p) => p.sessionId === sessionId)
								.flatMap((p) =>
									p.prompt.map(
										(/** @type {{ text?: string }} */ b) => b.text ?? "",
									),
								)
								.join("\n")
						: prompt;
					const mark = /PL-MARK-\w+/.exec(said)?.[0] ?? "none";
					notify(sessionId, {
						sessionUpdate: "agent_message_chunk",
						content: text(`recall:${mark}`),
					});
					return reply({ stopReason: "end_turn" });
				}
				turning += 1;
				const answer = await turn(sessionId, prompt).finally(() => {
					turning -= 1;
				});
				if ("error" in answer && answer.error) {
					send({ jsonrpc: "2.0", id: msg.id, error: answer.error });
					return;
				}
				reply(answer);
				for (const steps of afterReply.splice(0))
					void play(sessionId, steps, prompt);
				return;
			}
			// As claude-agent-acp answers it: read at the script's next `readSteered`, dropped by a cancel.
			case "_session/steering": {
				const blocks = msg.params?.prompt ?? [];
				mkdirSync(PICKED_DIR, { recursive: true });
				appendFileSync(
					join(PICKED_DIR, "steers.jsonl"),
					`${JSON.stringify({ sessionId: msg.params?.sessionId, at: Date.now(), prompt: blocks, meta: msg.params?._meta ?? null })}\n`,
				);
				// Takes it and never says so.
				if (cap("steerSilent")) return;
				if (!turning || cap("steerNoTurn"))
					return reply({ outcome: "promptRequired" });
				reply({ outcome: "injected" });
				const id = `steer-${Date.now().toString(36)}-${nextId++}`;
				lifecycle(id, "queued");
				steered.push(id);
				onSteered?.();
				return;
			}
			case "session/cancel": {
				const target = String(msg.params?.sessionId ?? "");
				const child = childCancels.get(target);
				if (child) {
					childCancels.delete(target);
					child();
					return;
				}
				mkdirSync(PICKED_DIR, { recursive: true });
				appendFileSync(
					join(PICKED_DIR, "cancels.jsonl"),
					`${JSON.stringify({ sessionId: target, at: Date.now() })}\n`,
				);
				cancelRequested = true;
				// Claude Code drops what the stopped turn had not read, and says so.
				for (const id of steered.splice(0)) lifecycle(id, "cancelled");
				onCancel?.();
				onCancel = null;
				return;
			}
			default:
				if (msg.id !== undefined) reply({});
		}
	});
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
	// A version probe (`<bin> --version`) gets the version alone, as the real CLI prints it.
	if (CLI_VERSION && process.argv.includes("--version"))
		process.stdout.write(`${CLI_VERSION}
`);
	else if (AS === "claude" && process.argv.at(-2) === "auth") claudeAuth();
	else if (process.argv.includes("serve") && process.argv.includes("--stdio"))
		serveOpenCode2();
	else run();
}
