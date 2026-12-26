// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** What a person types to add an MCP server, read as an address or a command, and its name. */
import type {
	HarnessStatus,
	SharedMcpDef,
	SharedMcpServerView,
	SharedServerPreview,
	SharedSource,
} from "@prismalens/contracts";
import { parseArgs } from "./AgentDetail";

export interface AgentChoice {
	id: string;
	label: string;
}

export function installedAgents(hs: readonly HarnessStatus[]): AgentChoice[] {
	return hs
		.filter((h) => h.installed)
		.map((h) => ({ id: h.id, label: h.label }));
}

const NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;

/** A name agents can be given: a shared server reaches them as `pl-<name>`. */
export function serverName(key: string): string {
	return key
		.toLowerCase()
		.replace(/[^a-z0-9-]+/g, "-")
		.replace(/^-+/, "")
		.slice(0, 40)
		.replace(/-+$/, "");
}

/** `name`, or the first free `name-2`, `name-3`. */
export function freeName(name: string, taken: readonly string[]): string {
	if (!name || !taken.includes(name)) return name;
	for (let n = 2; ; n++) {
		const next = `${name.slice(0, 40 - `-${n}`.length)}-${n}`;
		if (!taken.includes(next)) return next;
	}
}

/** Why `name` can't be used; a taken one would replace that server. */
export function nameProblem(
	name: string,
	taken: readonly string[],
): string | null {
	if (!NAME.test(name)) return "Lowercase letters, digits and -, up to 40.";
	return taken.includes(name) ? `You already have ${name}.` : null;
}

export const removedLine = (removed: SharedServerPreview["removed"]) =>
	`Removed from the URL: ${removed.join(", ")}`;

/** Origin and path only; what parsing took off, in the words the form names it. */
export function cleanUrl(
	text: string,
): { url: string; removed: SharedServerPreview["removed"] } | null {
	let u: URL;
	try {
		u = new URL(text.trim());
	} catch {
		return null;
	}
	if (u.protocol !== "http:" && u.protocol !== "https:") return null;
	const removed: SharedServerPreview["removed"] = [];
	if (u.username || u.password) removed.push("sign-in");
	if (u.search) removed.push("query");
	if (u.hash) removed.push("fragment");
	return { url: `${u.origin}${u.pathname === "/" ? "" : u.pathname}`, removed };
}

export type TypedTool =
	| {
			kind: "address";
			url: string;
			removed: SharedServerPreview["removed"];
			name: string;
	  }
	| { kind: "command"; command: string; args: string[]; name: string }
	| { kind: "problem"; problem: string };

const LOCAL = /^(localhost|127\.0\.0\.1|\[::1\])(?=[:/]|$)/i;
/** `mcp.example.com/path` with no scheme; a program such as `server.exe` is not one. */
const BARE_HOST = /^[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?(\/\S*)?$/i;
const PROGRAM = /^[^/]*\.(exe|cmd|bat|com|ps1|sh|js|mjs|cjs|ts|py|rb)$/i;

/** One line as typed; null while it is empty. */
export function readTool(line: string): TypedTool | null {
	const text = line.trim();
	if (!text) return null;
	const address = /^https?:\/\//i.test(text)
		? text
		: LOCAL.test(text)
			? `http://${text}`
			: BARE_HOST.test(text) && !PROGRAM.test(text)
				? `https://${text}`
				: null;
	if (address) {
		const url = /\s/.test(address) ? null : cleanUrl(address);
		return url
			? { kind: "address", ...url, name: hostName(new URL(url.url).hostname) }
			: { kind: "problem", problem: "This address isn't complete." };
	}
	if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text))
		return {
			kind: "problem",
			problem: "Use an address that starts with https.",
		};
	const words = parseArgs(text);
	if (typeof words === "string") return { kind: "problem", problem: words };
	const [command, ...args] = words;
	return command
		? { kind: "command", command, args, name: commandName(command, args) }
		: null;
}

/** `mcp.linear.app` is `linear`. */
function hostName(host: string): string {
	if (/^[\d.]+$|^\[/.test(host)) return serverName(host);
	const named = host.replace(/^((mcp|api|www)\.)+(?=[^.]+\.)/i, "");
	return serverName(named.split(".")[0] ?? named);
}

/** Programs that start another one, and their words that aren't its name. */
const RUNNERS =
	/^(npx|bunx|pnpx|uvx|pipx|npm|pnpm|yarn|bun|uv|deno|docker|podman|node|python3?|py)$/i;
const RUNNER_WORDS = /^(run|exec|dlx|x|tool|start)$/i;
/** Names that say nothing; the folder or scope around them does. */
const PLAIN =
	/^(mcp|server|mcp-server|index|main|cli|start|dist|build|src|bin)$/i;

function commandName(command: string, args: readonly string[]): string {
	const base = program(command);
	if (!RUNNERS.test(base)) return tidy([base]);
	const rest = args.filter((a) => !a.startsWith("-") && !RUNNER_WORDS.test(a));
	// An image is a container's last word; its flags' values come before it.
	const target = /^(docker|podman)$/i.test(base) ? rest.at(-1) : rest[0];
	return target
		? tidy(target.split(/[\\/]/).filter(Boolean).reverse())
		: tidy([base]);
}

const program = (path: string) =>
	(path.split(/[\\/]/).at(-1) ?? path).replace(/\.(exe|cmd|bat|com)$/i, "");

/** The first part, last to first, that names something, without its version, file type and "mcp". */
function tidy(parts: readonly string[]): string {
	const plain = parts.map((part) =>
		serverName(
			part
				.replace(/^@/, "")
				.replace(/(.)[@:][^@:]*$/, "$1")
				.replace(/\.[cm]?[jt]s$|\.(py|rb|sh|jar)$/i, ""),
		),
	);
	const name = plain.find((p) => p && !PLAIN.test(p)) ?? plain[0] ?? "";
	return (
		name
			.replace(/^(mcp-server-|server-|mcp-)/, "")
			.replace(/-(mcp-server|mcp|server)$/, "") || name
	);
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** `node, 2 arguments` or `mcp.example.com`. */
export function serverLine(s: SharedMcpServerView): string {
	if (s.transport !== "stdio") return s.host ?? "";
	const args = s.argCount ? plural(s.argCount, "argument") : null;
	return [s.command && program(s.command), args].filter(Boolean).join(", ");
}

export const DOTS = "••••••";

const quoted = (arg: string) => (/^$|[\s"]/.test(arg) ? `"${arg}"` : arg);

/** What runs, line by line, as a person would type it; a stored value is dots. */
export function definitionLines(def: SharedMcpDef): string[] {
	if (def.type === "http") {
		const query = def.query.map((n) => `${n}=${DOTS}`).join("&");
		return [
			query ? `${def.url}?${query}` : def.url,
			...def.headers.map((n) => `${n}: ${DOTS}`),
		];
	}
	return [
		...def.env.map((n) => `${n}=${DOTS}`),
		[def.command, ...def.args]
			.map((a) => (typeof a === "string" ? quoted(a) : DOTS))
			.join(" "),
	];
}

/** Who gets it, in a row: every installed agent, one by name, or how many. */
export function agentsLine(
	recipients: readonly string[],
	agents: readonly AgentChoice[],
	labelOf: (id: string) => string,
): string {
	if (!recipients.length) return "No agents";
	if (agents.length > 1 && agents.every((a) => recipients.includes(a.id)))
		return "All agents";
	return recipients.length === 1
		? labelOf(recipients[0] as string)
		: `${recipients.length} agents`;
}

/**
 * The agent's entry a server was copied from, while it is still there; a server that records
 * none matches its agent's entry of the same name.
 */
export function copySource(
	sources: readonly SharedSource[],
	{
		fromSource: from,
		fromAgent,
		name,
	}: Pick<SharedMcpServerView, "fromSource" | "fromAgent" | "name">,
): SharedSource | undefined {
	return sources.find((s) =>
		from
			? s.agent === from.agent && s.path === from.path && s.key === from.key
			: s.agent === fromAgent && serverName(s.key) === name,
	);
}
