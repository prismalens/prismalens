// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { createHmac, randomUUID } from "node:crypto";
import { EventEmitter, once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { querySupervisor, servicePipe } from "../host/config/index.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type AppProcess, appCommand, controlServer, retryDelay, serviceEnv, supervise } from "./service-run.js";

class FakeApp extends EventEmitter {
	connected = true;
	sent: unknown[] = [];
	killed: unknown[] = [];
	constructor(readonly pid: number) {
		super();
	}
	send(message: unknown) {
		this.sent.push(message);
		return true;
	}
	kill(signal: unknown) {
		this.killed.push(signal);
		return true;
	}
}

function running() {
	const apps: FakeApp[] = [];
	const lines: string[] = [];
	const supervisor = supervise({
		start: async () => {
			const app = new FakeApp(100 + apps.length);
			apps.push(app);
			return app as unknown as AppProcess;
		},
		log: (line) => lines.push(line),
	});
	return { apps, lines, supervisor };
}

describe("supervise", () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it("starts the app again 5 s after any exit, a clean one included", async () => {
		vi.useFakeTimers();
		const { apps, supervisor, lines } = running();
		await vi.advanceTimersByTimeAsync(0);
		expect(supervisor.status()).toMatchObject({ state: "running", child: 100, starts: 1 });
		apps[0]?.emit("exit", 0);
		await vi.advanceTimersByTimeAsync(4_999);
		expect(supervisor.status()).toMatchObject({ state: "waiting", child: null, lastExit: 0 });
		expect(apps).toHaveLength(1);
		await vi.advanceTimersByTimeAsync(1);
		expect(supervisor.status()).toMatchObject({ state: "running", child: 101, starts: 2 });
		expect(lines).toEqual(["PrismaLens exited (0); starting it again in 5s"]);
	});

	it("waits longer after each quick exit, and starts over after a minute's run", async () => {
		vi.useFakeTimers();
		const { apps, lines } = running();
		await vi.advanceTimersByTimeAsync(0);
		apps[0]?.emit("exit", 1);
		await vi.advanceTimersByTimeAsync(5_000);
		apps[1]?.emit("exit", 1);
		await vi.advanceTimersByTimeAsync(9_999);
		expect(apps).toHaveLength(2);
		await vi.advanceTimersByTimeAsync(1);
		expect(apps).toHaveLength(3);
		await vi.advanceTimersByTimeAsync(60_000);
		apps[2]?.emit("exit", 1);
		await vi.advanceTimersByTimeAsync(0);
		expect(lines.map((l) => /in (\d+)s/.exec(l)?.[1])).toEqual(["5", "10", "5"]);
		expect([1, 2, 3, 4, 5, 50].map(retryDelay)).toEqual([5_000, 10_000, 20_000, 40_000, 60_000, 60_000]);
	});

	it("a stop asks the app once over IPC and starts nothing after it exits", async () => {
		vi.useFakeTimers();
		const { apps, supervisor } = running();
		await vi.advanceTimersByTimeAsync(0);
		supervisor.stop();
		supervisor.stop();
		expect(apps[0]?.sent).toEqual(["prismalens:stop"]);
		expect(supervisor.status().state).toBe("stopping");
		apps[0]?.emit("exit", 143);
		await supervisor.done;
		await vi.advanceTimersByTimeAsync(120_000);
		expect(apps).toHaveLength(1);
		expect(apps[0]?.killed).toEqual([]);
	});

	it("kills an app that hasn't stopped after 12 s", async () => {
		vi.useFakeTimers();
		const { apps, supervisor } = running();
		await vi.advanceTimersByTimeAsync(0);
		supervisor.stop();
		await vi.advanceTimersByTimeAsync(11_999);
		expect(apps[0]?.killed).toEqual([]);
		await vi.advanceTimersByTimeAsync(1);
		expect(apps[0]?.killed).toEqual(["SIGKILL"]);
	});

	it("a stop during the wait ends it at once", async () => {
		vi.useFakeTimers();
		const { apps, supervisor } = running();
		await vi.advanceTimersByTimeAsync(0);
		apps[0]?.emit("exit", 1);
		await vi.advanceTimersByTimeAsync(0);
		supervisor.stop();
		await supervisor.done;
		expect(apps).toHaveLength(1);
	});
});

describe("controlServer", () => {
	const status = { pid: 1, state: "running" as const, child: 2, starts: 1, lastExit: null };
	/** What each end proves with, computed here rather than by the code under test. */
	const proof = (token: string, ...parts: string[]) =>
		createHmac("sha256", token).update(parts.join("|")).digest("hex");
	const MINE = "c".repeat(32);

	async function serving() {
		const token = randomUUID();
		const stop = vi.fn();
		const server = controlServer(token, { status: () => status, stop, done: Promise.resolve() });
		const path = servicePipe({ token });
		server.listen(path);
		await once(server, "listening");
		return { token, stop, server, path };
	}

	/** One exchange: reads the server's nonce line, sends what `line` makes of it, returns both parts. */
	async function ask(path: string, line: (nonce: string) => string) {
		const socket = connect(path);
		let got = "";
		let sent = false;
		socket.on("error", () => {});
		socket.on("data", (d) => {
			got += d;
			if (sent || !got.includes("\n")) return;
			sent = true;
			socket.write(line(got.slice(0, got.indexOf("\n"))));
		});
		await once(socket, "close");
		const newline = got.indexOf("\n");
		return { nonce: got.slice(0, newline), reply: got.slice(newline + 1) };
	}

	const signed = (token: string, request: string) => (nonce: string) =>
		`${MINE} ${request} ${proof(token, "caller", nonce, MINE, request)}\n`;

	it("sends a nonce first, stops on a proven stop, and proves it holds the token in every answer", async () => {
		const { token, stop, server, path } = await serving();
		const body = JSON.stringify(status);
		try {
			const asked = await ask(path, signed(token, "status"));
			expect(asked.nonce).toMatch(/^[0-9a-f]{32}$/);
			expect(asked.reply).toBe(`${proof(token, "supervisor", MINE, asked.nonce, body)} ${body}`);
			expect(stop).not.toHaveBeenCalled();
			const stopped = await ask(path, signed(token, "stop"));
			expect(stopped.reply).toBe(`${proof(token, "supervisor", MINE, stopped.nonce, body)} ${body}`);
			expect(stopped.nonce).not.toBe(asked.nonce);
			expect(stop).toHaveBeenCalledTimes(1);
		} finally {
			server.close();
		}
	});

	it("destroys a caller holding the wrong token, or sending the token itself, without answering or stopping", async () => {
		const { token, stop, server, path } = await serving();
		try {
			const wrong = await ask(path, signed("not-the-token", "stop"));
			expect(wrong.nonce).toMatch(/^[0-9a-f]{32}$/);
			expect(wrong.reply).toBe("");
			const clear = await ask(path, () => `${token} stop\n`);
			expect(clear.nonce).toMatch(/^[0-9a-f]{32}$/);
			expect(clear.reply).toBe("");
			expect(stop).not.toHaveBeenCalled();
		} finally {
			server.close();
		}
	});

	it("answers querySupervisor with the status, and stops when it asks for a stop", async () => {
		const { token, stop, server } = await serving();
		try {
			expect(await querySupervisor({ token }, "status")).toEqual(status);
			expect(stop).not.toHaveBeenCalled();
			expect(await querySupervisor({ token }, "stop")).toEqual(status);
			expect(stop).toHaveBeenCalledTimes(1);
		} finally {
			server.close();
		}
	});
});

describe("what the supervisor starts", () => {
	it("replaces the task's Path with the unit's PATH instead of passing both", () => {
		expect(serviceEnv({ Path: "C:\\old", USERPROFILE: "C:\\u" }, { PATH: "C:\\new" })).toEqual({
			PATH: "C:\\new",
			USERPROFILE: "C:\\u",
		});
	});

	it("keeps npm's Node and launcher as they are", () => {
		expect(appCommand(["C:\\n\\node.exe", "C:\\p\\launcher.js"])).toEqual({
			argv: ["C:\\n\\node.exe", "C:\\p\\launcher.js"],
			env: {},
		});
	});

	it.runIf(process.platform === "win32")(
		"follows the installer's wrapper to the runtime it names now, after an update too (Windows paths)",
		() => {
			const root = mkdtempSync(join(tmpdir(), "pl wrapper-"));
			try {
				const wrapper = join(root, "bin", "pl.cmd");
				mkdirSync(join(root, "bin"));
				for (const version of ["0.6.0", "0.6.1"]) {
					const dir = join(root, "runtime", version);
					const app = join(dir, "app", "dist", "bin", "prismalens.js");
					mkdirSync(join(app, ".."), { recursive: true });
					mkdirSync(join(dir, "node"));
					writeFileSync(app, "");
					writeFileSync(join(dir, "node", "node.exe"), "");
					writeFileSync(wrapper, `@echo off\r\nrem x\r\n"%~dp0..\\runtime\\${version}\\bin\\pl.cmd" %*\r\n`);
					expect(appCommand([wrapper])).toEqual({
						argv: [join(dir, "node", "node.exe"), app],
						env: { PRISMALENS_INSTALL: "standalone" },
					});
				}
			} finally {
				rmSync(root, { recursive: true, force: true });
			}
		},
	);
});
