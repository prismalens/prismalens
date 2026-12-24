// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { createServer, type Server, type Socket } from "node:net";
import { AGENT_MARK, killProcessTree, spawnAgent } from "@prismalens/agent-host";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { isInsideAgent } from "./caller.js";
import { callerHost } from "./caller-host.js";

vi.setConfig({ testTimeout: 60_000 }); // starts real processes, slow on a loaded Windows machine (#1154)

const SLOW = 60_000;
const WINDOWS_OR_LINUX = process.platform === "win32" || process.platform === "linux";
const host = callerHost();

const HAS_V6 = await new Promise<boolean>((resolve) => {
	const probe = createServer().once("error", () => resolve(false));
	probe.listen(0, "::1", () => probe.close(() => resolve(true)));
});

/** Connects, says its pid, and waits. */
const CONNECT = `const s=require("node:net").connect(Number(process.env.PL_TEST_PORT),process.env.PL_TEST_HOST||"127.0.0.1",()=>s.write(String(process.pid)));setTimeout(()=>{},120000)`;
/** Starts CONNECT as its child, without the mark, and stays alive. */
const PARENT = `const env={...process.env};for(const k of Object.keys(env))if(k.toUpperCase()===process.env.PL_TEST_MARK)delete env[k];require("node:child_process").spawn(process.execPath,["-e",process.env.PL_TEST_CONNECT],{env,stdio:"ignore",windowsHide:true});setTimeout(()=>{},120000)`;
/** Starts CONNECT detached and exits, leaving it with no living parent. */
const ORPHAN = `require("node:child_process").spawn(process.execPath,["-e",process.env.PL_TEST_CONNECT],{detached:true,stdio:"ignore",windowsHide:true}).unref()`;

interface Peer {
	pid: number;
	clientPort: number;
}

let server: Server;
let serverPort: number;
let v6: Server | undefined;
let v6Port: number;
const sockets: Socket[] = [];
const children: ChildProcess[] = [];
const orphans: number[] = [];
const waiting: ((peer: Peer) => void)[] = [];

async function listen(address: string): Promise<Server> {
	const made = createServer((socket) => {
		sockets.push(socket);
		socket.on("error", () => {});
		socket.once("data", (data) => waiting.shift()?.({ pid: Number(String(data)), clientPort: socket.remotePort as number }));
	});
	made.listen(0, address);
	await once(made, "listening");
	return made;
}
const portOf = (s: Server) => (s.address() as { port: number }).port;

beforeAll(async () => {
	server = await listen("127.0.0.1");
	serverPort = portOf(server);
	if (!HAS_V6) return;
	v6 = await listen("::1");
	v6Port = portOf(v6);
});

afterAll(() => {
	for (const child of children) child.kill("SIGKILL");
	for (const pid of orphans) {
		try {
			process.kill(pid, "SIGKILL");
		} catch {}
	}
	for (const socket of sockets) socket.destroy();
	server.close();
	v6?.close();
});

function environment(over: Record<string, string>): NodeJS.ProcessEnv {
	const env = Object.fromEntries(
		Object.entries(process.env).filter(([key]) => !key.toUpperCase().endsWith(AGENT_MARK) && key !== "OTHER"),
	);
	return { ...env, PL_TEST_PORT: String(serverPort), PL_TEST_CONNECT: CONNECT, ...over };
}

async function start(env: Record<string, string>, script = CONNECT): Promise<Peer> {
	const peer = new Promise<Peer>((resolve) => waiting.push(resolve));
	const child = spawn(process.execPath, ["-e", script], { env: environment(env), stdio: "ignore", windowsHide: true });
	children.push(child);
	return peer;
}

async function found(pid: number) {
	const held = (await host.processes()).find((p) => p.pid === pid);
	if (!held) throw new Error(`process ${pid} is not listed`);
	return held;
}

const markOf = async (env: Record<string, string>) => host.mark(await found((await start(env)).pid));

describe("the platform's caller host", () => {
	it("gives exactly the child's pid as the owner of its connection", async () => {
		const peer = await start({});
		expect(await host.owners(peer.clientPort, serverPort)).toEqual([peer.pid]);
	}, SLOW);

	it.runIf(HAS_V6)("gives exactly the child's pid as the owner of its connection to ::1 (on a machine with ::1)", async () => {
		const peer = await start({ PL_TEST_HOST: "::1", PL_TEST_PORT: String(v6Port) });
		expect(await host.owners(peer.clientPort, v6Port)).toEqual([peer.pid]);
	}, SLOW);

	it("lists the child with this process as its parent", async () => {
		const peer = await start({});
		expect((await found(peer.pid)).parent).toBe(process.pid);
	}, SLOW);

	it("finds the mark in a child that has it", async () => {
		expect(await markOf({ [AGENT_MARK]: "1" })).toBe("present");
	}, SLOW);

	it.runIf(WINDOWS_OR_LINUX)("finds no mark in a child without it (Windows and Linux)", async () => {
		expect(await markOf({})).toBe("absent");
	}, SLOW);

	it.runIf(process.platform === "darwin")("cannot say a mark is absent (macOS leaves it out silently)", async () => {
		expect(await markOf({})).toBe("unknown");
	}, SLOW);

	it("answers unknown for a process whose birth does not match, marked or not", async () => {
		for (const env of [{ [AGENT_MARK]: "1" }, {}] as Record<string, string>[]) {
			const held = await found((await start(env)).pid);
			expect(await host.mark({ ...held, birth: `${held.birth}1` })).toBe("unknown");
		}
	}, SLOW);

	it.runIf(WINDOWS_OR_LINUX)("does not take the mark's text inside a value for it (Windows and Linux)", async () => {
		expect(await markOf({ OTHER: `${AGENT_MARK}=1` })).toBe("absent");
	}, SLOW);

	it.runIf(WINDOWS_OR_LINUX)("does not take a variable ending in the mark's name for it (Windows and Linux)", async () => {
		expect(await markOf({ [`X${AGENT_MARK}`]: "1" })).toBe("absent");
	}, SLOW);
});

describe("isInsideAgent on this platform", () => {
	const inside = (peer: Peer) =>
		isInsideAgent(host, { clientPort: peer.clientPort, serverPort }, { self: process.pid, agents: [] });

	async function orphan(env: Record<string, string>) {
		const peer = await start(env, ORPHAN);
		orphans.push(peer.pid);
		const intermediate = children.at(-1) as ChildProcess;
		if (intermediate.exitCode === null) await once(intermediate, "exit");
		return peer;
	}

	it.runIf(WINDOWS_OR_LINUX)("is true for a marked process whose parent has exited (Windows and Linux)", async () => {
		expect(await inside(await orphan({ [AGENT_MARK]: "1" }))).toBe(true);
	}, SLOW);

	it("is false for an unmarked process whose parent has exited", async () => {
		expect(await inside(await orphan({}))).toBe(false);
	}, SLOW);

	const parentEnv = () => environment({ PL_TEST_MARK: AGENT_MARK }) as Record<string, string>;

	it("is true for an unmarked child of a launched agent, with no agent recorded", async () => {
		const connected = new Promise<Peer>((resolve) => waiting.push(resolve));
		const agent = spawnAgent({ command: process.execPath, args: ["-e", PARENT], cwd: process.cwd(), env: parentEnv() });
		children.push(agent);
		const peer = await connected;
		orphans.push(peer.pid);
		try {
			expect(peer.pid).not.toBe(agent.pid);
			expect(await inside(peer)).toBe(true);
		} finally {
			killProcessTree(agent, "SIGKILL", process.platform, true);
		}
	}, SLOW);

	it("is false for the same child of a plain process with no mark", async () => {
		const connected = new Promise<Peer>((resolve) => waiting.push(resolve));
		const parent = spawn(process.execPath, ["-e", PARENT], { env: parentEnv(), stdio: "ignore", windowsHide: true });
		children.push(parent);
		const peer = await connected;
		orphans.push(peer.pid);
		expect(peer.pid).not.toBe(parent.pid);
		expect(await inside(peer)).toBe(false);
	}, SLOW);
});
