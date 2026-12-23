// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The PrismaLens set's MCP servers as one session receives them (#1180 §3.3): a snapshot the
 * person approved, bound to its files' hashes and its values, sent as `pl-<name>` to each
 * recipient. Every file is hashed again at each session open, with no cache.
 */
import { createHash } from "node:crypto";
import { createReadStream, statSync } from "node:fs";
import { createRequire } from "node:module";
import { delimiter, isAbsolute, join, parse, resolve } from "node:path";
import type { McpServer } from "@agentclientprotocol/sdk/unstable";
import type {
	LoadedItem,
	SharedMcpDef,
	SharedMcpServerStored,
} from "@prismalens/contracts/schemas";

/** Files over this are refused at share: `Too large to check`. */
export const MAX_HASHED_FILE = 64 * 1024 * 1024;

export const sharedServerName = (name: string) => `pl-${name}`;

export class ShareRefused extends Error {
	constructor(
		readonly code:
			| "relative-path"
			| "too-large"
			| "not-found"
			| "unreadable"
			| "value-path",
		message: string,
	) {
		super(message);
		this.name = "ShareRefused";
	}
}

/** sha256 of a file, or null when it is missing; throws `too-large` past the limit. */
export async function hashFile(path: string): Promise<string | null> {
	let size: number;
	try {
		const st = statSync(path);
		if (!st.isFile()) return null;
		size = st.size;
	} catch {
		return null;
	}
	if (size > MAX_HASHED_FILE)
		throw new ShareRefused("too-large", "Too large to check");
	const hash = createHash("sha256");
	for await (const chunk of createReadStream(path)) hash.update(chunk);
	return hash.digest("hex");
}

/** `command` as an absolute path through the agent's planned `PATH`; null when not found. */
export function resolveCommand(
	command: string,
	env: Readonly<Record<string, string | undefined>>,
	platform: string = process.platform,
): string | null {
	const isFile = (p: string) => {
		try {
			return statSync(p).isFile();
		} catch {
			return false;
		}
	};
	if (isAbsolute(command)) return isFile(command) ? command : null;
	if (/[\\/]/.test(command))
		throw new ShareRefused("relative-path", "Uses a relative path");
	const path = env.PATH ?? env.Path ?? "";
	// Windows can't start a file with no extension, and Node ships `npx` beside `npx.cmd`.
	const known = (env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";");
	const named = known.some((e) =>
		command.toLowerCase().endsWith(e.toLowerCase()),
	);
	const exts =
		platform !== "win32" ? [""] : named ? ["", ...known] : [...known, ""];
	for (const dir of path.split(delimiter).filter(Boolean))
		for (const ext of exts) {
			const p = resolve(dir, command + ext);
			if (isFile(p)) return p;
		}
	return null;
}

const URL_LIKE = /^[a-z][a-z0-9+.-]*:\/\//i;
const FILE_EXT = /\.(?:[cm]?[jt]s|py|rb|sh|ps1|bat|cmd|jar|json|toml|ya?ml)$/i;

/**
 * The absolute file a stdio argument names (the whole argument, or a flag's value after `=`), else
 * null. One naming a file relative to the folder the server starts in, each thread's own, is
 * refused; a scoped package name such as `@scope/pkg` names no file.
 */
export function fileArg(arg: string): string | null {
	const value = /^--?[^=]+=/.test(arg) ? arg.slice(arg.indexOf("=") + 1) : arg;
	if (!value || value.startsWith("@") || URL_LIKE.test(value)) return null;
	if (isAbsolute(value)) return value;
	if (/^~|[\\/]/.test(value) || FILE_EXT.test(value) || /^\.\.?$/.test(value))
		throw new ShareRefused("relative-path", "Uses a relative path");
	return null;
}

/** Refuses a value that fills a stdio argument and names a file by `fileArg`: approval binds only the definition's own files. */
export function refuseValueFiles(
	def: SharedMcpDef,
	values: Readonly<Record<string, string>>,
): void {
	if (def.type !== "stdio") return;
	for (const [i, a] of def.args.entries()) {
		const v = typeof a === "string" ? undefined : values[a.value];
		let file = false;
		try {
			file = v !== undefined && fileArg(v) !== null;
		} catch {
			file = true;
		}
		if (file)
			throw new ShareRefused(
				"value-path",
				`Argument ${i + 1} holds a secret that looks like a path; move it to an environment variable`,
			);
	}
}

/** The value names a definition reads: env, header, argument and query names. */
export function valueNamesOf(def: SharedMcpDef): string[] {
	if (def.type === "stdio")
		return [
			...new Set([
				...def.env,
				...def.args.flatMap((a) => (typeof a === "string" ? [] : [a.value])),
			]),
		];
	return [...new Set([...def.headers, ...def.query])];
}

/** The hash approval binds values to: the definition, its files' hashes and its value names. */
export function sharedServerHash(
	def: SharedMcpDef,
	files: SharedMcpServerStored["files"],
): string {
	return createHash("sha256")
		.update(
			JSON.stringify({
				def,
				files: [...files].sort((a, b) => a.path.localeCompare(b.path)),
				values: valueNamesOf(def).sort(),
			}),
		)
		.digest("hex");
}

/**
 * What a stdio definition binds at share: the command resolved to an absolute path, and the
 * sha256 of it and of every argument that is an absolute path to an existing file.
 */
export async function bindFiles(
	def: SharedMcpDef,
	env: Readonly<Record<string, string | undefined>>,
	hash: (path: string) => Promise<string | null> = hashFile,
): Promise<{ def: SharedMcpDef; files: SharedMcpServerStored["files"] }> {
	if (def.type !== "stdio") return { def, files: [] };
	const named = def.args.flatMap((a) => {
		const file = typeof a === "string" ? fileArg(a) : null;
		return file ? [file] : [];
	});
	const command = resolveCommand(def.command, env);
	if (!command) throw new ShareRefused("not-found", "Command not found");
	// The command must hash: delivery checks only stored digests, so an unhashed one is never checked.
	let digest: string | null;
	try {
		digest = await hash(command);
	} catch (err) {
		if (err instanceof ShareRefused) throw err;
		throw new ShareRefused("unreadable", "Command could not be read");
	}
	if (!digest) throw new ShareRefused("not-found", "Command not found");
	const files: SharedMcpServerStored["files"] = [
		{ path: command, sha256: digest },
	];
	for (const path of new Set(named.filter((p) => p !== command))) {
		const sha256 = await hash(path);
		if (sha256) files.push({ path, sha256 });
	}
	return { def: { ...def, command }, files };
}

/** Why a shared server is not sent to this agent now, as What loads says it; null when it is sent. */
export type NotSent =
	| "Not a recipient"
	| "Not sent: needs values"
	| "Not sent: no HTTP"
	| "Not sent: name taken"
	| "Not sent: no PrismaLens tools"
	| "Changed"
	| "Needs an absolute script path";

export interface SharedDelivery {
	/** For ACP `mcpServers` on `session/new`, `session/load` and `session/resume` alike. */
	servers: McpServer[];
	/** One row per shared server for What loads. */
	items: LoadedItem[];
	/** Every value sent, for the scrubbers. */
	hidden: string[];
	/** With `runFile`: the servers for the agent's run file, and the env its references read. */
	runFile?: RunFileServers;
}

/** The servers whose key or sign-in PrismaLens adds on the way out, so the agent holds neither. */
export interface SharedRelay {
	servers: ReadonlySet<string>;
	/** The run's gateway address and bearer; null for a run without one. */
	run: { url: string; token: string } | null;
}

/** `s` as its agent gets it through the run's gateway. */
function throughGateway(
	s: SharedMcpServerStored,
	{ url, token }: NonNullable<SharedRelay["run"]>,
): SharedMcpServerStored {
	return {
		...s,
		def: {
			type: "http",
			url: `${url}/servers/${s.name}`,
			headers: ["Authorization"],
			query: [],
		},
		values: { Authorization: `Bearer ${token}` },
	};
}

/** Servers as a run file holds them, each value a `${PL_SV_<server>_<n>}` the child's env answers. */
export interface RunFileServers {
	servers: Record<string, Record<string, unknown>>;
	env: Record<string, string>;
}

/** `s` for a run file: every value an env reference, so the file never holds one (#1180 §3.3). */
export function toRunFile(s: SharedMcpServerStored): RunFileServers {
	const env: Record<string, string> = {};
	const prefix = `PL_SV_${s.name.toUpperCase().replaceAll("-", "_")}`;
	const slot = (value: string) => {
		const key = `${prefix}_${Object.keys(env).length + 1}`;
		env[key] = value;
		return `\${${key}}`;
	};
	const ref = (n: string) => slot(s.values[n] ?? "");
	// deepagents expands every `${VAR}` in the file once, so a literal holding `${` goes in a slot.
	const lit = (x: string) => (x.includes("${") ? slot(x) : x);
	const pairs = (names: readonly string[]) =>
		Object.fromEntries(names.map((n) => [n, ref(n)]));
	const name = sharedServerName(s.name);
	if (s.def.type === "stdio")
		return {
			servers: {
				[name]: {
					command: lit(s.def.command),
					args: s.def.args.map((a) =>
						typeof a === "string" ? lit(a) : ref(a.value),
					),
					env: pairs(s.def.env),
				},
			},
			env,
		};
	// The URL ACP would get, query values encoded, in one slot: deepagents substitutes plain text.
	const url = slot(httpUrl(s));
	return {
		servers: {
			[name]: { type: "http", url, headers: pairs(s.def.headers) },
		},
		env,
	};
}

/** The arguments `toMcp` sends: the definition's, with each value put in. */
function argvOf(s: SharedMcpServerStored): string[] {
	if (s.def.type !== "stdio") return [];
	return s.def.args.map((a) =>
		typeof a === "string" ? a : (s.values[a.value] ?? ""),
	);
}

/** Node options that take the next argument as their value (nodejs.org/api/cli.html). */
const NODE_VALUE_FLAGS = new Set([
	"-r",
	"--require",
	"--import",
	"--loader",
	"--experimental-loader",
	"-C",
	"--conditions",
	"--input-type",
	"--title",
	"--env-file",
	"--watch-path",
	"--inspect-port",
	"--disable-warning",
	"--redirect-warnings",
]);
/** Options after which Node runs no script file: code given inline, stdin, or a package.json script. */
const NODE_NO_SCRIPT =
	/^(?:-[a-zA-Z]*[ep][a-zA-Z]*|--eval|--print|--run|-)(?:=|$)/;

/** The script Node loads from `argv`: the first argument after Node's own options; null for none. */
export function nodeEntry(argv: readonly string[]): string | null {
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i] as string;
		if (a === "--") return argv[i + 1] ?? null;
		if (NODE_NO_SCRIPT.test(a)) return null;
		if (!a.startsWith("-")) return a;
		if (!a.includes("=") && NODE_VALUE_FLAGS.has(a)) i++;
	}
	return null;
}

/**
 * Whether a `node` server's entry script is one Node would load relative to `cwd`, each thread's
 * own folder. Approval has no folder, so it hashed no such file.
 */
function relativeScript(s: SharedMcpServerStored, cwd: string): boolean {
	if (
		s.def.type !== "stdio" ||
		parse(s.def.command).name.toLowerCase() !== "node"
	)
		return false;
	const entry = nodeEntry(argvOf(s));
	if (!entry || isAbsolute(entry)) return false;
	try {
		createRequire(join(cwd, "noop.js")).resolve(`./${entry}`);
		return true;
	} catch {
		return false;
	}
}

/** An HTTP server's URL with its query values put in, form-encoded. */
function httpUrl(s: SharedMcpServerStored): string {
	if (s.def.type !== "http") return "";
	const url = new URL(s.def.url);
	for (const q of s.def.query) url.searchParams.set(q, s.values[q] ?? "");
	return url.toString();
}

/** An HTTP server's address and headers with its values put in, and each value in every form sent. */
export function httpTarget(s: SharedMcpServerStored): {
	url: string;
	headers: Record<string, string>;
	values: string[];
} {
	const v = (n: string) => s.values[n] ?? "";
	return {
		url: httpUrl(s),
		headers:
			s.def.type === "http"
				? Object.fromEntries(s.def.headers.map((n) => [n, v(n)]))
				: {},
		values: sentValues(s),
	};
}

function sentValues(s: SharedMcpServerStored): string[] {
	const out = valueNamesOf(s.def)
		.map((n) => s.values[n] ?? "")
		.filter(Boolean);
	// A query value travels form-encoded inside the URL, so its scrubbers need that form too.
	if (s.def.type === "http")
		for (const q of s.def.query) {
			const form = new URLSearchParams([["", s.values[q] ?? ""]])
				.toString()
				.slice(1);
			if (form && form !== s.values[q]) out.push(form);
		}
	return out;
}

function toMcp(s: SharedMcpServerStored): McpServer {
	const name = sharedServerName(s.name);
	const v = (n: string) => s.values[n] ?? "";
	if (s.def.type === "stdio")
		return {
			name,
			command: s.def.command,
			args: argvOf(s),
			env: s.def.env.map((n) => ({ name: n, value: v(n) })),
		};
	return {
		type: "http",
		name,
		url: httpUrl(s),
		headers: s.def.headers.map((n) => ({ name: n, value: v(n) })),
	};
}

/**
 * Which shared servers reach `agent` on this session open. `ownNames`: the MCP server names in
 * the agent's own config; one already named `pl-<name>` keeps the shared one from being sent.
 */
export async function deliverShared(
	stored: readonly SharedMcpServerStored[],
	agent: string,
	o: {
		/** Whether the session takes HTTP servers; `unknown` before it opens, as Settings sees it. */
		http: boolean | "unknown";
		ownNames: readonly string[];
		/** deepagents reads servers from its run file, which holds env references, never a value. */
		runFile?: boolean;
		/** The folder the session starts in; a node script relative to it is not sent. */
		cwd?: string | null;
		relay?: SharedRelay;
		hash?: (path: string) => Promise<string | null>;
	},
): Promise<SharedDelivery> {
	const hash = o.hash ?? ((p: string) => hashFile(p).catch(() => null));
	const out: SharedDelivery = { servers: [], items: [], hidden: [] };
	for (const s of stored) {
		const name = sharedServerName(s.name);
		const transport = s.def.type;
		// An HTTP server goes to a session only if it takes HTTP; before one opens that is unknown.
		const maybe = transport === "http" && o.http === "unknown";
		const row = (note: NotSent | null): LoadedItem => ({
			kind: "mcp",
			name,
			scope: "prismalens",
			path: null,
			disk: false,
			reported: null,
			state: note ? "not-sent" : maybe ? "unknown" : "loads",
			transport,
			layer: "config",
			...(note
				? { note }
				: maybe
					? { note: "Sent if the agent takes HTTP" }
					: {}),
		});
		const names = valueNamesOf(s.def);
		const relay =
			transport === "http" && o.relay?.servers.has(s.name) ? o.relay : null;
		let note: NotSent | null = null;
		if (!s.recipients.includes(agent)) note = "Not a recipient";
		else if (s.valuesFor !== s.hash || names.some((n) => !(n in s.values)))
			note = "Not sent: needs values";
		else if (transport === "http" && o.http === false)
			note = "Not sent: no HTTP";
		else if (o.ownNames.includes(name)) note = "Not sent: name taken";
		else if (relay && !relay.run) note = "Not sent: no PrismaLens tools";
		else if (o.cwd && relativeScript(s, o.cwd))
			note = "Needs an absolute script path";
		else
			for (const f of s.files)
				if ((await hash(f.path)) !== f.sha256) {
					note = "Changed";
					break;
				}
		out.items.push(row(note));
		if (note) continue;
		const sent = relay?.run ? throughGateway(s, relay.run) : s;
		if (o.runFile) {
			const file = toRunFile(sent);
			out.runFile = {
				servers: { ...out.runFile?.servers, ...file.servers },
				env: { ...out.runFile?.env, ...file.env },
			};
		} else out.servers.push(toMcp(sent));
		out.hidden.push(...sentValues(s));
		if (relay?.run) out.hidden.push(relay.run.token);
	}
	return out;
}

/** What one run's session gets of the PrismaLens set, resolved by the product before launch. */
export interface RunShared {
	/** For ACP `mcpServers`; `pick` drops HTTP ones where the agent takes none. */
	servers: McpServer[];
	/** Every value sent, for the scrubbers. */
	hidden: string[];
	/** The servers for an agent that reads them from its run file (deepagents). */
	runFile?: RunFileServers;
	/** The set's instructions revision now. */
	revision: string;
	/** The revision the thread's session holds (`heldSharedRevision`), for a reopen. */
	held?: string | null;
	/** Null when the agent is not a recipient or there is no text. */
	instructions: string | null;
	/** `configFingerprint` for this session's `agent_loadout` report. */
	fingerprint: string;
	profile: "own" | "clean";
}
