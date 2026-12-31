// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { TERMINAL_SOCKET_PATH } from "@prismalens/wire";
import { DeviceConnections } from "../../host/access/device-connections.js";
import { terminalKeyFor } from "../../host/auth/index.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { type Pty, type PtyFactory, scriptArgs } from "./pty.js";
import { stopThreadScripts, stopThreadTerminals } from "../../agents/harness/thread-scripts.js";
import { type GateDevice, TerminalGate } from "./terminal-gate.js";
import { TerminalSocketServer } from "./terminal-socket.js";

vi.setConfig({ testTimeout: 5_000 }); // slowest test 150 ms; 3x, rounded up to the second, at least 5 s (#1154)

const SECRET = "s".repeat(64);
const HOST_DEVICE: GateDevice = {
	id: "host",
	scopes: ["threads:read", "threads:operate", "admin:access"],
};
const PHONE: GateDevice = {
	id: "phone",
	scopes: ["threads:read", "threads:operate"],
};

class FakePty implements Pty {
	written: string[] = [];
	paused = false;
	killed = false;
	private data?: (d: string) => void;
	private exit?: (e: { exitCode: number | null }) => void;
	onData(l: (d: string) => void) {
		this.data = l;
	}
	onExit(l: (e: { exitCode: number | null }) => void) {
		this.exit = l;
	}
	write(d: string) {
		this.written.push(d);
	}
	resize() {}
	pause() {
		this.paused = true;
	}
	resume() {
		this.paused = false;
	}
	kill() {
		this.killed = true;
	}
	emit(d: string) {
		this.data?.(d);
	}
	end(code: number) {
		this.exit?.({ exitCode: code });
	}
}

let server: Server;
let port: number;
let gate: TerminalGate;
let ptys: FakePty[];
let spawned: Parameters<PtyFactory>[0][];
let cookieDevice: GateDevice | null;
let peer: string;
let sockets: TerminalSocketServer;

const factory: PtyFactory = (o) => {
	spawned.push(o);
	const p = new FakePty();
	ptys.push(p);
	return p;
};

beforeEach(async () => {
	ptys = [];
	spawned = [];
	cookieDevice = HOST_DEVICE;
	peer = "127.0.0.1";
	server = createServer();
	await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
	port = (server.address() as AddressInfo).port;
	gate = new TerminalGate({
		secret: () => SECRET,
		listeningPort: () => port,
		peerAddress: () => peer,
	});
	rebuild();
	server.on("upgrade", (req, socket, head) => {
		if (!sockets.handleUpgrade(req, socket, head)) socket.destroy();
	});
});

afterEach(async () => {
	sockets.closeAll();
	await new Promise<void>((r) => server.close(() => r()));
});

function rebuild(over: Partial<ConstructorParameters<typeof TerminalSocketServer>[0]> = {}) {
	sockets?.closeAll();
	sockets = new TerminalSocketServer({
		gate,
		connections: new DeviceConnections(),
		authenticate: async () => cookieDevice,
		loadPty: async () => factory,
		shell: () => ({ file: "sh", args: [], cwd: "/" }),
		env: () => ({}),
		highWater: 64,
		lowWater: 16,
		...over,
	});
}

const origin = () => `http://127.0.0.1:${port}`;
function request(headers: Record<string, string> = {}): IncomingMessage {
	return {
		headers: { host: `127.0.0.1:${port}`, origin: origin(), ...headers },
		socket: { remoteAddress: "127.0.0.1" },
	} as unknown as IncomingMessage;
}

function open(
	ticket: string | undefined,
	headers: Record<string, string> = {},
	query = "",
): Promise<{ ws: WebSocket; status: number | "open" }> {
	const params = [ticket ? `ticket=${ticket}` : "", query].filter(Boolean).join("&");
	const url = `ws://127.0.0.1:${port}${TERMINAL_SOCKET_PATH}${params ? `?${params}` : ""}`;
	const ws = new WebSocket(url, { headers: { origin: origin(), ...headers } });
	return new Promise((resolve) => {
		ws.on("open", () => resolve({ ws, status: "open" }));
		ws.on("unexpected-response", (_req, res) =>
			resolve({ ws, status: res.statusCode ?? 0 }),
		);
		ws.on("error", () => resolve({ ws, status: 0 }));
	});
}

const hostKey = () => terminalKeyFor(HOST_DEVICE.id, SECRET);
const ticketFor = async (device = HOST_DEVICE) => {
	const minted = await gate.mintTicket(request(), device, terminalKeyFor(device.id, SECRET));
	if (!("ticket" in minted)) throw new Error(`refused: ${minted.reason}`);
	return minted.ticket;
};

describe("TerminalGate.availability", () => {
	it("is available to the host's own browser holding its key", async () => {
		expect(await gate.availability(request(), HOST_DEVICE, hostKey(), true)).toEqual({
			available: true,
		});
	});

	it("is not-host for a paired phone or laptop, key or not", async () => {
		expect(
			await gate.availability(request(), PHONE, terminalKeyFor(PHONE.id, SECRET), true),
		).toEqual({ available: false, reason: "not-host" });
	});

	it("is not-host through tailscale serve, even for the host's own device and key", async () => {
		const proxied = request({
			host: "box.tail1234.ts.net",
			origin: "https://box.tail1234.ts.net",
			"x-forwarded-host": "box.tail1234.ts.net",
		});
		expect(await gate.availability(proxied, HOST_DEVICE, hostKey(), true)).toEqual({
			available: false,
			reason: "not-host",
		});
	});

	it("is no-key for the host's browser without its key, or with another device's", async () => {
		expect(await gate.availability(request(), HOST_DEVICE, undefined, true)).toEqual({
			available: false,
			reason: "no-key",
		});
		expect(
			await gate.availability(request(), HOST_DEVICE, terminalKeyFor("other", SECRET), true),
		).toEqual({ available: false, reason: "no-key" });
	});

	it("is unsupported when the PTY module did not load", async () => {
		expect(await gate.availability(request(), HOST_DEVICE, hostKey(), false)).toEqual({
			available: false,
			reason: "unsupported",
		});
	});

	it("mints no ticket for a remote device", async () => {
		expect(
			await gate.mintTicket(request(), PHONE, terminalKeyFor(PHONE.id, SECRET)),
		).toEqual({ reason: "not-host" });
		peer = "100.64.0.7";
		expect(await gate.mintTicket(request(), HOST_DEVICE, hostKey())).toEqual({
			reason: "not-host",
		});
	});
});

describe("TerminalSocketServer", () => {
	it("opens a shell for the host and carries input and output", async () => {
		const { ws, status } = await open(await ticketFor());
		expect(status).toBe("open");
		expect(ptys).toHaveLength(1);
		const got = new Promise<string>((r) => ws.once("message", (d) => r(String(d))));
		ptys[0].emit("hello");
		expect(await got).toBe("hello");
		ws.send(JSON.stringify({ t: "in", d: "ls" }));
		await vi.waitFor(() => expect(ptys[0].written).toEqual(["ls"]));
		ws.close();
		await vi.waitFor(() => expect(ptys[0].killed).toBe(true));
	});

	it.each([
		["no ticket", async () => undefined, {}],
		["an unknown ticket", async () => "nope", {}],
		["a request through a proxy", ticketFor, { "x-forwarded-for": "100.64.0.7" }],
		["a page on another localhost port", ticketFor, { origin: "http://localhost:5173" }],
	])("refuses %s with 403 and spawns nothing", async (_label, ticket, headers) => {
		const { status } = await open(await ticket(), headers);
		expect(status).toBe(403);
		expect(ptys).toHaveLength(0);
	});

	it("refuses a replayed ticket", async () => {
		const ticket = await ticketFor();
		const first = await open(ticket);
		expect(first.status).toBe("open");
		const second = await open(ticket);
		expect(second.status).toBe(403);
		expect(ptys).toHaveLength(1);
	});

	it("refuses an expired ticket", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		try {
			const ticket = await ticketFor();
			vi.setSystemTime(Date.now() + 31_000);
			expect((await open(ticket)).status).toBe(403);
		} finally {
			vi.useRealTimers();
		}
	});

	it("refuses a ticket when the cookie now names another device or a remote one", async () => {
		const ticket = await ticketFor();
		cookieDevice = PHONE;
		expect((await open(ticket)).status).toBe(403);
		cookieDevice = null;
		expect((await open(await ticketFor())).status).toBe(403);
		expect(ptys).toHaveLength(0);
	});

	it("writes a staged command with Enter, and refuses one with control characters", async () => {
		const { ws } = await open(await ticketFor());
		ws.send(JSON.stringify({ t: "run", d: "pl doctor" }));
		await vi.waitFor(() => expect(ptys[0].written).toEqual(["pl doctor\r"]));
		ws.send(JSON.stringify({ t: "run", d: "printf x\u000f" }));
		ws.send(JSON.stringify({ t: "run", d: "ls\nrm -rf ~" }));
		ws.send(JSON.stringify({ t: "in", d: "z" }));
		await vi.waitFor(() => expect(ptys[0].written).toEqual(["pl doctor\r", "z"]));
		ws.close();
	});

	it("starts a script's shell with its line and nothing else, once the line came", async () => {
		const { ws } = await open(await ticketFor(), {}, "script=1&cols=90&rows=20");
		expect(ptys).toHaveLength(0);
		ws.send(JSON.stringify({ t: "run", d: "pnpm dev" }));
		await vi.waitFor(() => expect(spawned).toHaveLength(1));
		expect(spawned[0]).toMatchObject({ file: "sh", args: scriptArgs({ file: "sh", args: [] }, "pnpm dev"), cols: 90, rows: 20 });
		ws.send(JSON.stringify({ t: "in", d: "q" }));
		await vi.waitFor(() => expect(ptys[0].written).toEqual(["q"]));
		const got = new Promise<string>((r) => ws.once("message", (d) => r(String(d))));
		ptys[0].end(130);
		expect(JSON.parse(await got)).toEqual({ t: "exit", code: 130 });
	});

	it.each([
		["typed input", { t: "in", d: "ls\r" }],
		["a line with control characters", { t: "run", d: "ls\nrm -rf ~" }],
	])("closes a script's socket that starts with %s, and starts no shell", async (_, frame) => {
		const { ws } = await open(await ticketFor(), {}, "script=1");
		const closed = new Promise((r) => ws.once("close", r));
		ws.send(JSON.stringify(frame));
		await closed;
		expect(spawned).toEqual([]);
	});

	it("closes a script's socket that waits for its line when its device is removed, and starts no shell", async () => {
		const connections = new DeviceConnections();
		rebuild({ connections });
		const { ws, status } = await open(await ticketFor(), {}, "script=1");
		expect(status).toBe("open");
		connections.end(HOST_DEVICE.id);
		await vi.waitFor(() => expect(ws.readyState).toBe(WebSocket.CLOSED));
		expect(spawned).toEqual([]);
	});

	it("counts a script's socket that waits for its line among the open terminals", async () => {
		rebuild({ maxSessions: 1 });
		const { ws } = await open(await ticketFor(), {}, "script=1");
		expect((await open(await ticketFor())).status).toBe(429);
		const closed = new Promise((r) => ws.once("close", r));
		ws.terminate();
		await closed;
		await vi.waitFor(async () => expect((await open(await ticketFor())).status).toBe("open"));
	});

	it("pauses the shell while the browser has too much unacknowledged output", async () => {
		const { ws } = await open(await ticketFor());
		ws.on("message", () => {});
		ptys[0].emit("x".repeat(80));
		expect(ptys[0].paused).toBe(true);
		ws.send(JSON.stringify({ t: "ack", n: 70 }));
		await vi.waitFor(() => expect(ptys[0].paused).toBe(false));
		ws.close();
	});

	it("tells the browser the exit code and kills the PTY when the shell exits", async () => {
		const { ws } = await open(await ticketFor());
		const got = new Promise<string>((r) => ws.once("message", (d) => r(String(d))));
		ptys[0].end(3);
		expect(JSON.parse(await got)).toEqual({ t: "exit", code: 3 });
		expect(ptys[0].killed).toBe(true);
	});

	it("does not throw on a malformed upgrade target", () => {
		const req = { url: "//[" } as IncomingMessage;
		expect(() => sockets.handleUpgrade(req, {} as never, Buffer.alloc(0))).not.toThrow();
		expect(sockets.handleUpgrade(req, {} as never, Buffer.alloc(0))).toBe(false);
	});

	it("keeps a PTY that throws after exit inside its session", async () => {
		const { ws } = await open(await ticketFor());
		ptys[0].resize = () => {
			throw new Error("Cannot resize a pty that has already exited");
		};
		const closed = new Promise((r) => ws.once("close", r));
		ws.send(JSON.stringify({ t: "resize", cols: 100, rows: 30 }));
		await closed;
		expect(ptys[0].killed).toBe(true);
	});

	it("kills the shell of a revoked device at once, even if the client ignores the close", async () => {
		rebuild({ recheckMs: 20 });
		const { ws } = await open(await ticketFor());
		cookieDevice = null;
		await vi.waitFor(() => expect(ptys[0].killed).toBe(true));
		ws.send(JSON.stringify({ t: "in", d: "echo revoked" }));
		await new Promise((r) => setTimeout(r, 30));
		expect(ptys[0].written).toEqual([]);
	});

	it("ends a terminal whose device was removed while its shell was loading, before anything is typed", async () => {
		const connections = new DeviceConnections();
		rebuild({
			connections,
			loadPty: async () => {
				connections.end(HOST_DEVICE.id);
				return factory;
			},
		});
		const { ws } = await open(await ticketFor());
		ws.send(JSON.stringify({ t: "in", d: "echo removed" }), () => {});
		await vi.waitFor(() => expect(ws.readyState).toBe(WebSocket.CLOSED));
		expect(ptys[0].killed).toBe(true);
		expect(ptys[0].written).toEqual([]);
	});

	it("holds the session cap while PTYs are still loading", async () => {
		let release!: () => void;
		const barrier = new Promise<void>((r) => {
			release = r;
		});
		rebuild({ maxSessions: 1, loadPty: async () => (await barrier, factory) });
		const first = open(await ticketFor());
		const second = open(await ticketFor());
		await new Promise((r) => setTimeout(r, 50));
		release();
		const statuses = [(await first).status, (await second).status].sort();
		expect(statuses).toEqual([429, "open"].sort());
		expect(ptys).toHaveLength(1);
	});

	it("ignores upgrades on other paths", () => {
		const req = { url: "/api/other" } as IncomingMessage;
		expect(sockets.handleUpgrade(req, {} as never, Buffer.alloc(0))).toBe(false);
	});

	it("passes thread, project and member query params to folder() and uses its result as pty cwd", async () => {
		const cwds: string[] = [];
		const folder = vi.fn(async () => "/repo/worktree-1");
		rebuild({
			folder,
			loadPty: async () => (opts) => {
				cwds.push(opts.cwd);
				return factory(opts);
			},
		});
		const { status } = await open(await ticketFor(), {}, "thread=t-42&project=p-7&member=m-2");
		expect(status).toBe("open");
		expect(folder).toHaveBeenCalledWith({
			thread: "t-42",
			project: "p-7",
			member: "m-2",
			script: null,
		});
		expect(cwds).toEqual(["/repo/worktree-1"]);
	});

	it.each([
		["returns null", async () => null],
		["throws", async () => { throw new Error("boom"); }],
	])("keeps the shell's own cwd when folder() %s", async (_, folder) => {
		const cwds: string[] = [];
		rebuild({
			folder,
			shell: () => ({ file: "sh", args: [], cwd: "/shell/default" }),
			loadPty: async () => (opts) => {
				cwds.push(opts.cwd);
				return factory(opts);
			},
		});
		const { status } = await open(await ticketFor(), {}, "thread=t-1");
		expect(status).toBe("open");
		expect(cwds).toEqual(["/shell/default"]);
	});
});

describe("a project script's terminal", () => {
	it.each([
		["its folder is not there", async () => "missing" as const],
		["finding its folder fails", async () => { throw new Error("boom"); }],
	])("is refused with 404 when %s, and no shell starts", async (_, folder) => {
		rebuild({ folder });

		const { status } = await open(await ticketFor(), {}, "thread=t-1&script=s-1");

		expect(status).toBe(404);
		expect(spawned).toEqual([]);
	});

	it("asks for the script's folder and starts its line there", async () => {
		const folder = vi.fn(async () => "/repo/web");
		rebuild({ folder });
		const { ws } = await open(await ticketFor(), {}, "project=p-1&script=s-1");
		ws.send(JSON.stringify({ t: "run", d: "pnpm dev" }));
		await vi.waitFor(() => expect(spawned).toHaveLength(1));

		expect(folder).toHaveBeenCalledWith({ thread: null, project: "p-1", member: null, script: "s-1" });
		expect(spawned[0]?.cwd).toBe("/repo/web");
		ws.close();
	});

	it("is killed when its thread ends, and another thread's and a plain terminal are not", async () => {
		const script = await open(await ticketFor(), {}, "thread=end-1&script=s");
		script.ws.send(JSON.stringify({ t: "run", d: "a" }));
		await vi.waitFor(() => expect(ptys).toHaveLength(1));
		const other = await open(await ticketFor(), {}, "thread=end-2&script=s");
		other.ws.send(JSON.stringify({ t: "run", d: "b" }));
		await vi.waitFor(() => expect(ptys).toHaveLength(2));
		const plain = await open(await ticketFor(), {}, "thread=end-1");
		await vi.waitFor(() => expect(ptys).toHaveLength(3));

		stopThreadScripts(["end-1"]);

		expect(ptys.map((p) => p.killed)).toEqual([true, false, false]);
		for (const { ws } of [script, other, plain]) ws.close();
	});

	it("goes with every other terminal of a thread whose folder goes, another thread's left alone", async () => {
		const script = await open(await ticketFor(), {}, "thread=go-1&script=s");
		script.ws.send(JSON.stringify({ t: "run", d: "a" }));
		await vi.waitFor(() => expect(ptys).toHaveLength(1));
		const plain = await open(await ticketFor(), {}, "thread=go-1");
		await vi.waitFor(() => expect(ptys).toHaveLength(2));
		const other = await open(await ticketFor(), {}, "thread=go-2");
		await vi.waitFor(() => expect(ptys).toHaveLength(3));

		stopThreadTerminals("go-1");

		expect(ptys.map((p) => p.killed)).toEqual([true, true, false]);
		for (const { ws } of [script, plain, other]) ws.close();
	});

	it("is no longer held once it has ended", async () => {
		const { ws } = await open(await ticketFor(), {}, "thread=end-3&script=s");
		ws.send(JSON.stringify({ t: "run", d: "a" }));
		await vi.waitFor(() => expect(ptys).toHaveLength(1));
		const got = new Promise<string>((r) => ws.once("message", (d) => r(String(d))));
		ptys[0]?.end(0);
		await got;
		const pty = ptys[0] as FakePty;
		pty.killed = false;

		stopThreadScripts(["end-3"]);

		expect(pty.killed).toBe(false);
	});
});
