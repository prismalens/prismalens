// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Reads an `strace -f -yy -o` trace of the API during an import scan or commit and names every
 * call that breaks #1239 (d): a socket or connect, a write to any socket but the API's own
 * loopback connection, a file opened outside the allowed roots, or a child the phase may not start.
 */
import path from "node:path";

/** @typedef {"scan" | "commit"} Phase */
/**
 * @typedef {object} VerdictInput
 * @property {Phase} phase
 * @property {number} apiPort the port the API listens on
 * @property {string} cwd the API's working folder, for a relative path
 * @property {string[]} roots folders the API process may open files under
 * @property {string[]} childRoots folders a commit's git child may also open files under
 * @property {string} mustOpen a folder the scan must open a file under, or the trace saw nothing
 */
/**
 * @typedef {object} Violation
 * @property {"socket" | "send" | "open" | "exec" | "io_uring" | "empty"} kind
 * @property {string} detail
 */
/**
 * @typedef {object} Call
 * @property {number} pid
 * @property {string} name
 * @property {string} args the text between the call's parentheses, as strace printed it
 */

const SEND = new Set([
	"write",
	"writev",
	"pwritev",
	"pwritev2",
	"send",
	"sendto",
	"sendmsg",
	"sendmmsg",
	"sendfile",
	"sendfile64",
	"splice",
	"tee",
	"vmsplice",
	"copy_file_range",
]);
/** The argument holding the fd written to, where it is not the first. */
const DEST_ARG = /** @type {Record<string, number>} */ ({
	splice: 2,
	copy_file_range: 2,
	tee: 1,
});
const OPEN = new Set(["open", "openat", "openat2", "creat"]);
const SOCKET_SETUP = new Set([
	"socket",
	"socketpair",
	"connect",
	"bind",
	"listen",
]);

/**
 * Splits one trace line into a call; signals, exits and `<... resumed>` tails give null.
 * @param {string} line
 * @returns {Call | null}
 */
export function parseCall(line) {
	const m = /^(?:\[pid\s+)?(\d+)\]?\s+([a-z_0-9]+)\((.*)$/.exec(line);
	if (!m) return null;
	const [, pid, name, rest] = /** @type {[string, string, string, string]} */ (
		m
	);
	const unfinished = rest.lastIndexOf(" <unfinished ...>");
	const end = unfinished >= 0 ? unfinished : rest.lastIndexOf(") = ");
	return { pid: Number(pid), name, args: end >= 0 ? rest.slice(0, end) : rest };
}

/**
 * The first double-quoted C string in `text`, unescaped as far as a path needs.
 * @param {string} text
 */
function firstString(text) {
	const m = /"((?:[^"\\]|\\.)*)"/.exec(text);
	return m ? unescapeC(m[1] ?? "") : null;
}

/** @param {string} text strace's C escapes: `\"`, `\\`, `\n`, `\74`, `\x3e` */
function unescapeC(text) {
	return text.replace(/\\(x[0-9a-f]{2}|[0-7]{1,3}|.)/g, (_, e) =>
		e[0] === "x"
			? String.fromCharCode(Number.parseInt(e.slice(1), 16))
			: /^[0-7]/.test(e)
				? String.fromCharCode(Number.parseInt(e, 8))
				: e === "n"
					? "\n"
					: e === "t"
						? "\t"
						: e,
	);
}

/** A socket's `-yy` tag opens with its protocol and `:[`, e.g. `TCP:[`. */
const SOCKET_OPEN = /^[A-Za-z][A-Za-z0-9-]*:\[/;

/**
 * Where the fd annotation opened by the `<` at `open` closes. strace escapes `<` and `>` in a
 * path (`\74`, `\76`, `print_quoted_string_ex(..., "<>")` in its `src/util.c`); a socket tag keeps
 * a literal `->` inside its `[...]`.
 * @param {string} s
 * @param {number} open
 */
function annotationEnd(s, open) {
	const socket = SOCKET_OPEN.test(s.slice(open + 1));
	let depth = 0;
	let quoted = false;
	for (let i = open + 1; i < s.length; i++) {
		const c = s[i];
		if (c === "\\") i++;
		else if (!socket) {
			if (c === ">") return i;
		} else if (quoted) {
			if (c === '"') quoted = false;
		} else if (c === '"') quoted = true;
		else if (c === "[") depth++;
		else if (c === "]") depth--;
		else if (c === ">" && depth === 0) return i;
	}
	return -1;
}

/**
 * A call's top-level arguments: commas inside strings, `[...]`, `{...}`, `(...)` and fd
 * annotations do not split.
 * @param {string} args
 */
export function splitArgs(args) {
	/** @type {string[]} */
	const out = [];
	let depth = 0;
	let start = 0;
	for (let i = 0; i < args.length; i++) {
		const c = args[i];
		if (c === '"') {
			for (i++; i < args.length && args[i] !== '"'; i++)
				if (args[i] === "\\") i++;
		} else if (c === "<" && /(?:\d|AT_FDCWD)$/.test(args.slice(start, i))) {
			const end = annotationEnd(args, i);
			if (end < 0) break;
			i = end;
		} else if (c === "[" || c === "{" || c === "(") depth++;
		else if (c === "]" || c === "}" || c === ")") depth--;
		else if (c === "," && depth === 0) {
			out.push(args.slice(start, i).trim());
			start = i + 1;
		}
	}
	out.push(args.slice(start).trim());
	return out;
}

/**
 * The `-y` annotation of one argument: `3</a/b>` gives `/a/b`, a path unescaped, a socket tag as printed.
 * @param {string} arg
 */
function fdTag(arg) {
	const m = /^(?:-?\d+|AT_FDCWD)</.exec(arg);
	if (!m) return null;
	const open = m[0].length - 1;
	const end = annotationEnd(arg, open);
	if (end !== arg.length - 1) return null;
	const body = arg.slice(open + 1, end);
	return SOCKET_OPEN.test(body) ? body : unescapeC(body);
}

/** @param {string} args */
const firstFdTag = (args) => fdTag(splitArgs(args)[0] ?? "");

/**
 * The `-y` annotation of the call's `n`th top-level argument.
 * @param {string} args
 * @param {number} n
 */
export const fdTagAt = (args, n) => fdTag(splitArgs(args)[n] ?? "");

/**
 * A socket's `-yy` tag, as `{proto, local, peer}`; anything else gives null.
 * @param {string} tag e.g. `TCP:[127.0.0.1:3100->127.0.0.1:51234]`
 */
export function socketTag(tag) {
	const m =
		/^(TCP|TCPv6|UDP|UDPv6|UDPLITE|UNIX(?:-STREAM|-DGRAM|-SEQPACKET)?|NETLINK|socket|RAW|RAWv6|PACKET)(?::\[(.*)\])?$/.exec(
			tag,
		);
	if (!m) return null;
	const [, proto = "", body = ""] = m;
	const [local = "", peer = ""] = body.split("->");
	return { proto, local, peer };
}

/** @param {string} endpoint `127.0.0.1:3100` or `[::1]:3100` */
function hostPort(endpoint) {
	const m = /^\[?(.*?)\]?:(\d+)$/.exec(endpoint);
	return m ? { host: m[1] ?? "", port: Number(m[2]) } : null;
}

/** @param {string} host */
const isLoopback = (host) =>
	/^127\./.test(host) || host === "::1" || /^::ffff:127\./.test(host);

/**
 * @param {string} file
 * @param {string[]} roots
 */
const under = (file, roots) =>
	roots.some(
		(r) => file === r || file.startsWith(r.endsWith("/") ? r : `${r}/`),
	);

/**
 * The git subcommand in an `execve` argv, skipping git's own options.
 * @param {string[]} argv
 */
export function gitSubcommand(argv) {
	for (let i = 1; i < argv.length; i++) {
		const a = argv[i] ?? "";
		if (a === "-c" || a === "-C" || a === "--git-dir" || a === "--work-tree")
			i++;
		else if (!a.startsWith("-")) return a;
	}
	return null;
}

/** @param {string} args an `execve` call's arguments */
function execArgv(args) {
	const list =
		/\[((?:"(?:[^"\\]|\\.)*"(?:\.\.\.)?(?:, )?)*)\]/.exec(args)?.[1] ?? "";
	return [...list.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1] ?? "");
}

/**
 * Every call in the trace that breaks the phase's guarantees, and what the trace saw.
 * @param {string} trace
 * @param {VerdictInput} input
 */
export function straceVerdict(trace, input) {
	/** @type {Violation[]} */
	const violations = [];
	/** Pids that ran `execve`: a commit's git, never the API's own threads. */
	const children = new Set();
	let openedUnderMustOpen = 0;
	let apiWrites = 0;
	let calls = 0;
	for (const line of trace.split("\n")) {
		const call = parseCall(line);
		if (!call) continue;
		calls++;
		const { pid, name, args } = call;
		// A thread's libuv loop sets up an epoll ring; only a SQPOLL ring carries file reads strace misses.
		if (name.startsWith("io_uring")) {
			if (name === "io_uring_setup" && /IORING_SETUP_SQPOLL\b/.test(args))
				violations.push({
					kind: "io_uring",
					detail: `${pid} ${name}: a SQPOLL ring's reads are not in the trace`,
				});
			continue;
		}
		if (name === "execve" || name === "execveat") {
			children.add(pid);
			const argv = execArgv(args);
			const isGit = path.posix.basename(argv[0] ?? "") === "git";
			const sub = isGit ? gitSubcommand(argv) : null;
			const allowed =
				input.phase === "commit" &&
				(sub === "rev-parse" || sub === "symbolic-ref");
			if (!allowed)
				violations.push({
					kind: "exec",
					detail: `${pid} ${name} ${JSON.stringify(argv)}`,
				});
			continue;
		}
		if (SOCKET_SETUP.has(name)) {
			// libuv gives a spawned child its stdio over an AF_UNIX socketpair; only a commit spawns.
			const childStdio =
				input.phase === "commit" &&
				(name === "socketpair" || name === "socket") &&
				/^AF_(UNIX|LOCAL)\b/.test(args);
			if (!childStdio)
				violations.push({
					kind: "socket",
					detail: `${pid} ${name}(${args.slice(0, 200)})`,
				});
			continue;
		}
		if (SEND.has(name)) {
			const tag = fdTagAt(args, DEST_ARG[name] ?? 0);
			const sock = tag ? socketTag(tag) : null;
			if (!sock) continue;
			const local = hostPort(sock.local);
			const peer = hostPort(sock.peer);
			const ownResponse =
				(sock.proto === "TCP" || sock.proto === "TCPv6") &&
				local?.port === input.apiPort &&
				isLoopback(local.host) &&
				!!peer &&
				isLoopback(peer.host);
			const childPipe =
				input.phase === "commit" && sock.proto.startsWith("UNIX");
			if (ownResponse) apiWrites++;
			else if (!childPipe)
				violations.push({ kind: "send", detail: `${pid} ${name} on ${tag}` });
			continue;
		}
		if (OPEN.has(name)) {
			const raw = firstString(args);
			if (raw === null) continue;
			let file = raw;
			if (!path.posix.isAbsolute(raw)) {
				const base =
					name === "open" || name === "creat" ? null : firstFdTag(args);
				file = path.posix.resolve(
					base?.startsWith("/") ? base : input.cwd,
					raw,
				);
			}
			file = path.posix.normalize(file);
			if (under(file, [input.mustOpen])) openedUnderMustOpen++;
			const roots = children.has(pid)
				? [...input.roots, ...input.childRoots]
				: input.roots;
			if (!under(file, roots))
				violations.push({ kind: "open", detail: `${pid} ${name} ${file}` });
		}
	}
	if (openedUnderMustOpen === 0 || apiWrites === 0)
		violations.push({
			kind: "empty",
			detail: `the trace saw ${calls} calls, ${openedUnderMustOpen} opens under ${input.mustOpen} and ${apiWrites} writes of the API's response: it did not watch the ${input.phase}`,
		});
	return {
		violations,
		stats: { calls, openedUnderMustOpen, apiWrites, children: children.size },
	};
}
