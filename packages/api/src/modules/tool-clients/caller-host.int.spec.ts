// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { createServer, type Server, type Socket } from "node:net";
import { AGENT_MARK } from "@prismalens/agent-host";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { identifyCaller } from "./caller.js";
import { callerHost } from "./caller-host.js";

const SLOW = 60_000;
const WINDOWS_OR_LINUX = process.platform === "win32" || process.platform === "linux";
const host = callerHost();

/** Connects, says its pid, and waits. */
const CONNECT = `const s=require("node:net").connect(Number(process.env.PL_TEST_PORT),"127.0.0.1",()=>s.write(String(process.pid)));setTimeout(()=>{},120000)`;
/** Starts CONNECT detached and exits, leaving it with no living parent. */
const ORPHAN = `require("node:child_process").spawn(process.execPath,["-e",process.env.PL_TEST_CONNECT],{detached:true,stdio:"ignore",windowsHide:true}).unref()`;

interface Peer {
	pid: number;
	clientPort: number;
}

let server: Server;
let serverPort: number;
const sockets: Socket[] = [];
const children: ChildProcess[] = [];
const orphans: number[] = [];
const waiting: ((peer: Peer) => void)[] = [];

beforeAll(async () => {
	server = createServer((socket) => {
		sockets.push(socket);
		socket.on("error", () => {});
		socket.once("data", (data) => waiting.shift()?.({ pid: Number(String(data)), clientPort: socket.remotePort as number }));
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	serverPort = (server.address() as { port: number }).port;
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

describe("identifyCaller on this platform", () => {
	const identify = (peer: Peer) =>
		identifyCaller(host, { clientPort: peer.clientPort, serverPort }, { self: process.pid, agents: [], firstAgentAt: null });

	async function orphan(env: Record<string, string>) {
		const peer = await start(env, ORPHAN);
		orphans.push(peer.pid);
		const intermediate = children.at(-1) as ChildProcess;
		if (intermediate.exitCode === null) await once(intermediate, "exit");
		return peer;
	}

	it.runIf(WINDOWS_OR_LINUX)("says inside for a marked process whose parent has exited (Windows and Linux)", async () => {
		expect(await identify(await orphan({ [AGENT_MARK]: "1" }))).toEqual({ inside: true });
	}, SLOW);

	it("says unknown for an unmarked process whose parent has exited", async () => {
		expect(await identify(await orphan({}))).toEqual({ inside: false, origin: "unknown" });
	}, SLOW);
});
