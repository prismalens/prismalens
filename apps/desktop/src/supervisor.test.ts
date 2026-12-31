// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { personEnv } from "@prismalens/agent-host/own-env";
import { withoutLogFields } from "prismalens/host/config";
import type { WorkspaceLockState } from "prismalens/host/config";
import { createServer } from "node:net";
import { describe, expect, it } from "vitest";
import {
	backendSpawn,
	pairOperatorSpawn,
	appendTail,
	backendUrl,
	nextFreePort,
	notReadyMessage,
	olderBackendDialog,
	planLaunch,
	portFree,
	portTakenDialog,
	refusalIcon,
	serviceStartCommands,
	stopDialog,
} from "./supervisor.js";

describe("supervisor", () => {
	describe("planLaunch", () => {
		const owner = { pid: 4321, port: 3005, startedAt: "2026-09-22T12:00:00.000Z" };
		const service = { unitPath: "/u", workspace: "/w", port: 7000, host: "0.0.0.0" };
		const base = {
			lock: { kind: "free" } as WorkspaceLockState,
			service: null,
			ownsWorkspace: false,
			storedPort: 6473,
			protocol: "http" as const,
		};

		it("attaches at the lock's host and port when it is held", () => {
			expect(
				planLaunch({
					...base,
					lock: { kind: "held", owner: { ...owner, host: "192.168.1.5" } },
					service,
					ownsWorkspace: true,
				}),
			).toEqual({
				kind: "attach",
				pid: 4321,
				target: { protocol: "http", host: "192.168.1.5", port: 3005 },
			});
		});

		it("attaches over loopback when the lock names a wildcard or no host", () => {
			for (const host of [undefined, "0.0.0.0", "::"]) {
				const plan = planLaunch({
					...base,
					protocol: "https",
					lock: { kind: "held", owner: { ...owner, host } },
				});
				expect(plan).toMatchObject({
					kind: "attach",
					target: { protocol: "https", host: "127.0.0.1", port: 3005 },
				});
			}
		});

		it("starts an installed service that owns the workspace", () => {
			expect(planLaunch({ ...base, service, ownsWorkspace: true })).toEqual({
				kind: "service",
				target: { protocol: "http", host: "127.0.0.1", port: 7000 },
			});
		});

		it("spawns on the stored port rather than start a service that was stopped and disabled", () => {
			expect(planLaunch({ ...base, service, ownsWorkspace: true, serviceDisabled: true })).toEqual({
				kind: "spawn",
				target: { protocol: "http", host: "127.0.0.1", port: 6473 },
			});
		});

		it("spawns on the stored port otherwise, whatever the lock's other states", () => {
			const locks: WorkspaceLockState[] = [
				{ kind: "free" },
				{ kind: "stale", owner },
				{ kind: "unreadable", ageMs: 1 },
				{ kind: "undecidable", reason: "EACCES" },
			];
			for (const lock of locks) {
				expect(planLaunch({ ...base, lock, service, ownsWorkspace: false })).toEqual({
					kind: "spawn",
					target: { protocol: "http", host: "127.0.0.1", port: 6473 },
				});
			}
		});
	});

	describe("serviceStartCommands", () => {
		it("starts and never enables", () => {
			const all = [
				...serviceStartCommands("systemd", "/u", 501),
				...serviceStartCommands("launchd", "/p.plist", 501),
			].flatMap((s) => s.argv);
			expect(all).not.toContain("enable");
			expect(serviceStartCommands("systemd", "/u", 501)[0]?.argv).toEqual([
				"systemctl", "--user", "start", "prismalens.service",
			]);
			expect(serviceStartCommands("launchd", "/p.plist", 501).at(-1)?.argv).toEqual([
				"launchctl", "kickstart", "gui/501/io.prismalens.server",
			]);
		});
	});

	describe("stopDialog", () => {
		it("offers Start it here or Quit when an attached backend goes away", () => {
			const d = stopDialog({ owned: false, code: null, stderrTail: [] });
			expect(d.kind).toBe("attached-gone");
			expect(d.message).toBe("PrismaLens stopped");
			expect(d.buttons).toEqual(["Start it here", "Quit"]);
		});

		it("offers retry, disconnect and quit when a connection is gone", () => {
			expect(stopDialog({ owned: false, code: null, stderrTail: [], connection: "http://127.0.0.1:6611" })).toEqual({ kind: "connection-gone", message: "PrismaLens stopped answering", detail: "The server at 127.0.0.1:6611 is no longer answering.", buttons: ["Retry", "Disconnect", "Quit"] });
		});

		it("names a newer database and offers the download", () => {
			const line = "Error: this database was written by a newer PrismaLens (0.6.0).";
			const d = stopDialog({ owned: true, code: 1, stderrTail: ["boot", line] });
			expect(d.kind).toBe("newer-database");
			expect(d.detail).toBe(line);
			expect(d.buttons).toEqual(["Download update", "Quit"]);
		});

		it("shows the exit code and the last stderr lines for any other exit", () => {
			const d = stopDialog({ owned: true, code: 3, stderrTail: ["a", "b"] });
			expect(d.kind).toBe("crashed");
			expect(d.message).toContain("exit code 3");
			expect(d.detail).toBe("a\nb");
			expect(d.buttons).toEqual(["Restart", "Quit"]);
		});
	});

	it("a new version that is installed but found its port taken says both, and offers Restart", () => {
		const fields = '{"service":{"name":"prismalens-api"},"context":"Bootstrap"}';
		const lines = [
			"PrismaLens 0.6.1 is installed and your data is kept, but it couldn't start. Fix the problem below, then start it again.",
			"Port 6473 on 127.0.0.1 is already in use. Press Restart to try again or to pick a free port.",
		];
		const d = stopDialog({ owned: true, code: 1, stderrTail: lines.map((line) => `ERROR: ${line} ${fields}`) });
		expect(d).toEqual({
			kind: "crashed",
			message: "PrismaLens stopped (exit code 1)",
			detail: lines.join("\n"),
			buttons: ["Restart", "Quit"],
		});
	});

	describe("portTakenDialog", () => {
		it("names the port and what holds it, never an instance id (#673 w50)", () => {
			const other = portTakenDialog({ port: 6473, byPrismaLens: false, freePort: null, homeFile: "/w/home.json" });
			expect(other.message).toBe("Port 6473 is in use by another program");
			expect(other.detail).toContain("/w/home.json");
			expect(other.buttons).toEqual(["Quit"]);
			const pl = portTakenDialog({ port: 6473, byPrismaLens: true, freePort: 6474, homeFile: "/w/home.json" });
			expect(pl.message).toBe("Port 6473 is in use by another PrismaLens");
			expect(pl.detail).not.toMatch(/instance [0-9a-f]{8}/);
			expect(pl.detail).toBe('Start this workspace on port 6474 this time, or stop what is listening on 6473 and relaunch. To move this workspace for good, change "port" in /w/home.json. To use that PrismaLens instead, start this one on the free port, then choose Connect to a server… from the tray with a link from `pl pair --operator` where that one runs.');
		});

		it("omits connection instructions when no free port is available", () => {
			const d = portTakenDialog({ port: 6473, byPrismaLens: true, freePort: null, homeFile: "/w/home.json" });
			expect(d.detail).not.toContain("To use that PrismaLens");
		});

		it("offers to start on a free port this time (#673 w50)", () => {
			const d = portTakenDialog({ port: 6473, byPrismaLens: true, freePort: 6474, homeFile: "/w/home.json" });
			expect(d.buttons).toEqual(["Start on port 6474", "Quit"]);
			expect(d.freePort).toBe(6474);
		});
	});

	describe("refusalIcon (#673 walk 4)", () => {
		it("shows info for a port-taken dialog with an alternative free port (#673 walk 4)", () => {
			const d = portTakenDialog({ port: 6473, byPrismaLens: true, freePort: 6474, homeFile: "/w/home.json" });
			expect(refusalIcon(d)).toBe("info");
		});

		it("shows error for a port-taken dialog when no free port is available (#673 walk 4)", () => {
			const d = portTakenDialog({ port: 6473, byPrismaLens: false, freePort: null, homeFile: "/w/home.json" });
			expect(refusalIcon(d)).toBe("error");
		});

		it("shows error for an older backend refusal (#673 walk 4)", () => {
			expect(refusalIcon(olderBackendDialog("http://127.0.0.1:6473"))).toBe("error");
		});

	});

	describe("nextFreePort", () => {
		it("takes the first free port after the taken one, or null", async () => {
			expect(await nextFreePort(6473, async (p) => p === 6475)).toBe(6475);
			expect(await nextFreePort(6473, async () => false, 3)).toBeNull();
		});
	});

	describe("withoutLogFields", () => {
		it("drops the level word and the record's JSON tail, keeping braces in the sentence", () => {
			expect(
				withoutLogFields(
					'ERROR: Database migration failed: Migration 20260922194029_connection_user_optional is missing migration.sql {"service":{"name":"prismalens-api"},"context":"Bootstrap"}',
				),
			).toBe("Database migration failed: Migration 20260922194029_connection_user_optional is missing migration.sql");
			expect(withoutLogFields('Bad value {"a": in the config')).toBe('Bad value {"a": in the config');
			expect(withoutLogFields("plain line")).toBe("plain line");
			expect(withoutLogFields('ERROR: Invalid config: {"host":"bad"}')).toBe('Invalid config: {"host":"bad"}');
		});

		it("is applied to a crashed backend's dialog", () => {
			const d = stopDialog({ owned: true, code: 1, stderrTail: ['ERROR: boom {"context":"Bootstrap"}'] });
			expect(d.detail).toBe("boom");
		});
	});

	describe("appendTail", () => {
		it("keeps the last lines across chunks", () => {
			let tail: string[] = [];
			tail = appendTail(tail, "one\ntwo\n", 3);
			tail = appendTail(tail, "three\r\nfour\n", 3);
			expect(tail).toEqual(["two", "three", "four"]);
		});
	});

	describe("pairOperatorSpawn", () => {
		it("runs `pair --operator` on the workspace under the same binary, as Node", () => {
			const plan = pairOperatorSpawn({
				execPath: "/path/to/electron",
				backendMain: "/path/to/prismalens.js",
				workspaceDir: "/home/u/.prismalens",
				env: { PATH: "/usr/bin" },
			});
			expect(plan.command).toBe("/path/to/electron");
			expect(plan.args).toEqual([
				"/path/to/prismalens.js",
				"pair",
				"--operator",
				"--home",
				"/home/u/.prismalens",
			]);
			expect(plan.env.ELECTRON_RUN_AS_NODE).toBe("1");
		});
	});

	describe("backendSpawn", () => {
		it("uses execPath as command and standard args without workspace", () => {
			const spawn = backendSpawn({
				execPath: "/path/to/electron",
				backendMain: "/path/to/prismalens.js",
				port: 3001,
				env: { PATH: "/usr/bin" },
			});
			expect(spawn.command).toBe("/path/to/electron");
			expect(spawn.args).toEqual([
				"/path/to/prismalens.js",
				"up",
				"--port",
				"3001",
				"--host",
				"127.0.0.1",
				"--no-open",
			]);
		});

		it("appends --home only when given", () => {
			const withoutWs = backendSpawn({
				execPath: "/path/to/electron",
				backendMain: "/path/to/prismalens.js",
				port: 3001,
				env: { PATH: "/usr/bin" },
			});
			expect(withoutWs.args).toEqual([
				"/path/to/prismalens.js",
				"up",
				"--port",
				"3001",
				"--host",
				"127.0.0.1",
				"--no-open",
			]);

			const withWs = backendSpawn({
				execPath: "/path/to/electron",
				backendMain: "/path/to/prismalens.js",
				port: 3001,
				workspaceDir: "/data/custom-workspace",
				env: { PATH: "/usr/bin" },
			});
			expect(withWs.args).toEqual([
				"/path/to/prismalens.js",
				"up",
				"--port",
				"3001",
				"--host",
				"127.0.0.1",
				"--no-open",
				"--home",
				"/data/custom-workspace",
			]);
		});

		it("carries ELECTRON_RUN_AS_NODE '1' and PRISMALENS_RUN_MODE 'electron'", () => {
			const spawn = backendSpawn({
				execPath: "/path/to/electron",
				backendMain: "/path/to/prismalens.js",
				port: 3001,
				env: { CUSTOM_ENV: "hello" },
			});
			expect(spawn.env.ELECTRON_RUN_AS_NODE).toBe("1");
			expect(spawn.env.PRISMALENS_RUN_MODE).toBe("electron");
			expect(spawn.env.CUSTOM_ENV).toBe("hello");
			// The person's own children get neither of ours that the backend set.
			expect(personEnv(spawn.env)).toEqual({
				CUSTOM_ENV: "hello",
				PRISMALENS_RUN_MODE: "electron",
			});
		});

		it("replaces PATH with loginShellPath when given and leaves input PATH otherwise", () => {
			const withLoginShell = backendSpawn({
				execPath: "/path/to/electron",
				backendMain: "/path/to/prismalens.js",
				port: 3001,
				env: { PATH: "/default/bin" },
				loginShellPath: "/login/shell/bin:/usr/bin",
			});
			expect(withLoginShell.env.PATH).toBe("/login/shell/bin:/usr/bin");

			const withoutLoginShell = backendSpawn({
				execPath: "/path/to/electron",
				backendMain: "/path/to/prismalens.js",
				port: 3001,
				env: { PATH: "/default/bin" },
			});
			expect(withoutLoginShell.env.PATH).toBe("/default/bin");
		});

		it("does not mutate the input env object", () => {
			const inputEnv: NodeJS.ProcessEnv = {
				PATH: "/usr/bin",
				EXISTING: "value",
			};
			const snapshot = { ...inputEnv };
			backendSpawn({
				execPath: "/path/to/electron",
				backendMain: "/path/to/prismalens.js",
				port: 3001,
				workspaceDir: "/data/ws",
				env: inputEnv,
				loginShellPath: "/shell/bin",
			});
			expect(inputEnv).toEqual(snapshot);
		});
	});

	describe("portFree", () => {
		it("is false for a port something is listening on", async () => {
			const server = createServer();
			await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
			const address = server.address();
			const port = typeof address === "object" && address ? address.port : 0;
			expect(await portFree(port)).toBe(false);
			await new Promise((r) => server.close(r));
			expect(await portFree(port)).toBe(true);
		});
	});

	describe("backendUrl", () => {
		it("formats protocol, host and port, bracketing IPv6", () => {
			expect(backendUrl({ protocol: "http", host: "127.0.0.1", port: 6473 })).toBe(
				"http://127.0.0.1:6473",
			);
			expect(backendUrl({ protocol: "https", host: "::1", port: 443 })).toBe(
				"https://[::1]:443",
			);
		});
	});
});

describe("notReadyMessage (#1356)", () => {
	const url = "http://127.0.0.1:6480";
	const head = `PrismaLens did not answer at ${url} within 31 s.`;

	it("names the lock path and pid of an attached backend, and how to recover", () => {
		expect(
			notReadyMessage(url, 30_600, { kind: "attach", pid: 4242, lockPath: "/h/.prismalens/prismalens.lock" }),
		).toBe(
			`${head} It waited on the backend holding /h/.prismalens/prismalens.lock (pid 4242). Stop that process, or delete the lock if nothing is running, then reopen.`,
		);
	});

	it("names the service, and the commands that check and restart it", () => {
		expect(notReadyMessage(url, 30_600, { kind: "service" })).toBe(
			`${head} It waited on the PrismaLens service; check it with \`pl service status\`, or restart it with \`pl service restart\`.`,
		);
	});

	it("names the lock a freshly spawned backend holds, and the logs folder it was given", () => {
		expect(
			notReadyMessage(url, 30_600, {
				kind: "spawn",
				lockPath: "/h/.prismalens/prismalens.lock",
				logs: "/elsewhere/pl-logs",
			}),
		).toBe(
			`${head} It waited on the backend it started, which holds /h/.prismalens/prismalens.lock; its log is in /elsewhere/pl-logs.`,
		);
	});

	it("explains a wait on the connected server", () => {
		expect(notReadyMessage(url, 30_600, { kind: "connection", url })).toBe(`${head} It waited on the server you connected to; check that ` + "`pl up`" + ` is running there.`);
	});

	it("names the dev server and how to start it", () => {
		expect(notReadyMessage(url, 30_600, { kind: "dev" })).toBe(
			`${head} It waited on the dev server; start it with \`pnpm dev\`.`,
		);
	});

	it("rounds the wait to whole seconds", () => {
		expect(notReadyMessage(url, 29_400, { kind: "dev" })).toContain("within 29 s.");
		expect(notReadyMessage(url, 29_500, { kind: "dev" })).toContain("within 30 s.");
	});
});
