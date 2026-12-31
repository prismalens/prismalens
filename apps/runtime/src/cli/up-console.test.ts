// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { createServer } from "node:net";
import { EventEmitter } from "node:events";
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as upConsole from "./up-console.js";
import {
	browserCommand,
	hasIpv6,
	lanBindHost,
	openTarget,
	writeRedirectFile,
	displayUrl,
	healthUrl,
	networkBindWarning,
	noAgentLine,
	portFree,
	portInUseLine,
	readTelemetryState,
	resolveBind,
	resolveConsoleMode,
	resolveLogDir,
	serviceHint,
	watchPairings,
	WSL_POWERSHELL,
	waitForReady,
} from "./up-console.js";

describe("resolveConsoleMode", () => {
	it("defaults to quiet", () => {
		expect(resolveConsoleMode({}, false)).toBe("quiet");
	});
	it("--verbose wins over the env", () => {
		expect(resolveConsoleMode({ PRISMALENS_LOG_CONSOLE: "quiet" }, true)).toBe(
			"verbose",
		);
	});
	it("honours PRISMALENS_LOG_CONSOLE=verbose without the flag", () => {
		expect(resolveConsoleMode({ PRISMALENS_LOG_CONSOLE: "verbose" }, false)).toBe(
			"verbose",
		);
	});
	it("treats an unknown env value as quiet", () => {
		expect(resolveConsoleMode({ PRISMALENS_LOG_CONSOLE: "loud" }, false)).toBe(
			"quiet",
		);
	});
});

describe("resolveLogDir", () => {
	it("defaults to <workspace>/logs", () => {
		expect(resolveLogDir({}, "/data/pl")).toBe(join("/data/pl", "logs"));
	});
	it("honours PRISMALENS_LOG_FILE_LOCATION and ignores the rotated base name", () => {
		expect(
			resolveLogDir(
				{
					PRISMALENS_LOG_FILE_LOCATION: "/var/log/pl",
					PRISMALENS_LOG_FILE_NAME: "app.log",
				},
				"/data/pl",
			),
		).toBe("/var/log/pl");
	});
});

describe("resolveBind and displayUrl", () => {
	it("gives 127.0.0.1 for 127.0.0.1, 0.0.0.0 and ::, and keeps an explicit host", () => {
		const bind = resolveBind({}, 6473);
		expect(bind).toEqual({ host: "127.0.0.1", port: 6473, protocol: "http" });
		expect(displayUrl(bind)).toBe("http://127.0.0.1:6473");

		expect(
			displayUrl({ host: "0.0.0.0", port: 8080, protocol: "https" }),
		).toBe("https://127.0.0.1:8080");
		expect(displayUrl({ host: "::", port: 8080, protocol: "http" })).toBe(
			"http://127.0.0.1:8080",
		);
		expect(
			displayUrl({ host: "localhost", port: 3001, protocol: "http" }),
		).toBe("http://localhost:3001");
		expect(
			displayUrl({ host: "192.168.1.5", port: 3001, protocol: "http" }),
		).toBe("http://192.168.1.5:3001");
	});
	it("brackets an IPv6 literal in the shown URL", () => {
		const url = displayUrl({ host: "::1", port: 3001, protocol: "http" });
		expect(url).toBe("http://[::1]:3001");
		expect(() => new URL(url)).not.toThrow();
	});
	it("shows a named host verbatim", () => {
		expect(
			displayUrl({ host: "pl.internal", port: 3001, protocol: "http" }),
		).toBe("http://pl.internal:3001");
	});
});

describe("healthUrl", () => {
	it("probes a wildcard bind over loopback", () => {
		for (const host of ["0.0.0.0", "::"]) {
			const url = healthUrl({ host, port: 3001, protocol: "http" });
			expect(url).toBe("http://127.0.0.1:3001/health");
			expect(() => new URL(url)).not.toThrow();
		}
	});
	it("brackets an IPv6 literal", () => {
		const url = healthUrl({ host: "::1", port: 3001, protocol: "http" });
		expect(url).toBe("http://[::1]:3001/health");
		expect(() => new URL(url)).not.toThrow();
	});
});

describe("waitForReady", () => {
	const noSleep = async () => {};

	it("resolves true once /health answers 200", async () => {
		let calls = 0;
		const fetchImpl = (async () => {
			calls += 1;
			if (calls < 3) throw new Error("ECONNREFUSED");
			return new Response("ok", { status: 200 });
		}) as unknown as typeof fetch;
		await expect(
			waitForReady("http://localhost:3001/health", {
				fetchImpl,
				sleep: noSleep,
				timeoutMs: 5_000,
			}),
		).resolves.toBe(true);
		expect(calls).toBe(3);
	});

	it("keeps polling on a non-200 and resolves false at the deadline", async () => {
		const fetchImpl = (async () =>
			new Response("starting", { status: 503 })) as unknown as typeof fetch;
		await expect(
			waitForReady("http://localhost:3001/health", {
				fetchImpl,
				sleep: noSleep,
				timeoutMs: 20,
				intervalMs: 1,
			}),
		).resolves.toBe(false);
	});
});

describe("noAgentLine (#673 S7)", () => {
	it("is one line naming Settings → Agent when no agent is installed, and null otherwise (#907)", () => {
		expect(noAgentLine([{ installed: false }, { installed: false }])).toBe(
			"No coding agent can run. Add one in Settings → Agent.",
		);
		expect(noAgentLine([{ installed: false }, { installed: true }])).toBe(null);
	});
});

describe("readTelemetryState", () => {
	const health = (body: unknown, status = 200) =>
		(async () =>
			new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

	it("reads unset, on and off out of /health", async () => {
		const states = ["on", "off", "unset"] as const;
		const actual = await Promise.all(
			states.map((telemetry) =>
				readTelemetryState("http://localhost:3001/health", health({ telemetry })),
			),
		);
		expect(actual).toEqual(states);
	});

	it("rejects the old notice value, a missing state, a non-200, junk and a network error", async () => {
		const offline = (async () => {
			throw new TypeError("fetch failed");
		}) satisfies typeof fetch;
		const failures = [
			health({ telemetry: "notice" }),
			health({ status: "ok" }),
			health({ telemetry: "undecided" }),
			health({ telemetry: "on" }, 201),
			health({ telemetry: "on" }, 503),
			async () => new Response("not JSON"),
			offline,
		];
		const actual = await Promise.all(
			failures.map((fetchImpl) => readTelemetryState("http://localhost:3001/health", fetchImpl)),
		);
		expect(actual).toEqual([null, null, null, null, null, null, null]);
	});

	it("directs the user to the Inbox and Settings with a link to the telemetry disclosure", () => {
		expect(Reflect.get(upConsole, "TELEMETRY_CHOICE")).toBe(
			"Usage counts are off until you choose: the row on the Inbox, or Settings \u2192 Usage data. https://docs.prismalens.io/trust#usage-telemetry",
		);
	});
});

describe("networkBindWarning (#673)", () => {
	it("says nothing for a loopback bind", () => {
		for (const host of ["127.0.0.1", "127.0.1.1", "localhost", "::1", "[::1]"]) {
			expect(networkBindWarning({ host, protocol: "http" })).toBeNull();
		}
	});
	it("prints one plain line for a network bind", () => {
		const line = networkBindWarning({ host: "0.0.0.0", protocol: "http" });
		expect(line).toMatch(/^Bound to 0\.0\.0\.0: .*plain HTTP/);
		expect(line).not.toMatch(/[\n{}]/);
		expect(networkBindWarning({ host: "::", protocol: "https" })).toMatch(
			/over HTTPS/,
		);
	});
});

describe("writeRedirectFile", () => {
	it("holds the link in a private file the browser opens instead of the URL", () => {
		const dir = mkdtempSync(join(tmpdir(), "pl-open-"));
		const url = "http://localhost:3001/pair#t0ken</script>";
		const file = writeRedirectFile(url, join(dir, "run"));
		const html = readFileSync(file, "utf8");
		expect(html).toContain("location.replace(");
		expect(html).not.toContain("</script>\"");
		expect(html).toContain("t0ken");
		if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
		expect(writeRedirectFile(url, join(dir, "run"))).not.toBe(file);
	});
});

describe("openTarget", () => {
	const url = "http://localhost:3001/pair#t0ken";
	const fakeProc = (env: NodeJS.ProcessEnv = {}) =>
		Object.assign(new EventEmitter(), { env, platform: process.platform });

	afterEach(() => vi.useRealTimers());

	it("returns no target under WSL, where the printed link is the way in", () => {
		const dir = mkdtempSync(join(tmpdir(), "pl-open-"));
		const proc = fakeProc({ WSL_DISTRO_NAME: "Ubuntu" });
		const runDir = join(dir, "run");
		expect(openTarget(url, runDir, proc)).toBeNull();
		expect(existsSync(runDir)).toBe(false);
	});

	it("falls back to the printed link when the run directory cannot be created", () => {
		const dir = mkdtempSync(join(tmpdir(), "pl-open-"));
		const runDir = join(dir, "run");
		writeFileSync(runDir, "a file where the directory belongs");
		expect(openTarget(url, runDir, fakeProc())).toBeNull();
		expect(openTarget(url, join(runDir, "nested"), fakeProc())).toBeNull();
	});

	it("openTarget writes the redirect page directly in the run folder it is given", () => {
		const runDir = join(mkdtempSync(join(tmpdir(), "pl-open-")), "r", "run");
		const file = fileURLToPath(openTarget(url, runDir, fakeProc()) as string);
		expect(dirname(file)).toBe(runDir);
		expect(basename(file)).toMatch(/^open-[0-9a-f]+\.html$/);
		expect(readFileSync(file, "utf8")).toContain("t0ken");
	});

	it.each(["SIGINT", "SIGTERM"])(
		"removes the token-bearing file when %s stops the process",
		(signal) => {
			const dir = mkdtempSync(join(tmpdir(), "pl-open-"));
			const proc = fakeProc();
			const file = fileURLToPath(openTarget(url, join(dir, "run"), proc) as string);
			expect(existsSync(file)).toBe(true);
			proc.emit(signal);
			expect(existsSync(file)).toBe(false);
		},
	);

	it("removes the file on exit and after the timer", () => {
		vi.useFakeTimers();
		const dir = mkdtempSync(join(tmpdir(), "pl-open-"));
		const proc = fakeProc();
		const file = fileURLToPath(openTarget(url, join(dir, "run"), proc) as string);
		vi.advanceTimersByTime(120_000);
		expect(existsSync(file)).toBe(false);
		const second = fileURLToPath(openTarget(url, join(dir, "run"), proc) as string);
		proc.emit("exit");
		expect(existsSync(second)).toBe(false);
	});
});

describe("browserCommand", () => {
	const url = "http://localhost:3001/pair#t0ken";

	it("opens with the platform's own opener", () => {
		expect(browserCommand("darwin", {}, url)).toEqual({
			file: "open",
			args: [url],
		});
		expect(browserCommand("win32", {}, url)).toEqual({
			file: join(process.env.SystemRoot ?? "C:\\Windows", "System32", "cmd.exe"),
			args: ["/c", "start", '""', url],
		});
		expect(browserCommand("linux", { DISPLAY: ":0" }, url)).toEqual({
			file: "xdg-open",
			args: [url],
		});
	});

	it("opens under WSL with wslview when on PATH", () => {
		expect(
			browserCommand(
				"linux",
				{ WSL_DISTRO_NAME: "Ubuntu", DISPLAY: ":0" },
				url,
				{ isOnPath: (bin) => bin === "wslview" },
			),
		).toEqual({
			file: "wslview",
			args: [url],
		});
		expect(
			browserCommand(
				"linux",
				{ WSL_INTEROP: "/run/WSL/1_interop" },
				url,
				{ isOnPath: (bin) => bin === "wslview" },
			),
		).toEqual({
			file: "wslview",
			args: [url],
		});
	});

	it("opens under WSL with a PowerShell literal when wslview is missing", () => {
		const pairingUrl = "http://localhost:3170/pair#token123&foo=bar";
		expect(
			browserCommand(
				"linux",
				{ WSL_DISTRO_NAME: "Ubuntu", DISPLAY: ":0" },
				pairingUrl,
				{ isOnPath: () => false, which: () => "/mnt/c/ps/powershell.exe" },
			),
		).toEqual({
			file: "/mnt/c/ps/powershell.exe",
			args: [
				"-NoProfile",
				"-NonInteractive",
				"-Command",
				`Start-Process '${pairingUrl}'`,
			],
		});
	});

	it("falls back to System32's PowerShell when Windows is off PATH (appendWindowsPath=false)", () => {
		expect(
			browserCommand("linux", { WSL_DISTRO_NAME: "Ubuntu", PATH: "/usr/bin" }, url, {
				isOnPath: () => false,
				which: () => null,
			})?.file,
		).toBe(WSL_POWERSHELL);
	});

	it("doubles a single quote so the URL stays one PowerShell literal", () => {
		const command = browserCommand(
			"linux",
			{ WSL_INTEROP: "/run/WSL/1_interop" },
			"http://h/it's",
			{ isOnPath: () => false },
		);
		expect(command?.args.at(-1)).toBe("Start-Process 'http://h/it''s'");
	});

	it("opens nothing on CI or on Linux with no display", () => {
		expect(browserCommand("darwin", { CI: "true" }, url)).toBeNull();
		expect(browserCommand("linux", {}, url)).toBeNull();
	});
});

describe("serviceHint", () => {
	const hint = "For a machine that should always be on: pl service install";
	it("shown for a foreground pl up on Linux, macOS and Windows", () => {
		for (const platform of ["linux", "darwin", "win32"] as const) {
			expect(serviceHint({ platform, env: {}, serviceOwnsWorkspace: false })).toBe(hint);
		}
	});
	it("linux with empty env and serviceOwnsWorkspace false returns pl service install hint", () => {
		expect(
			serviceHint({ platform: "linux", env: {}, serviceOwnsWorkspace: false }),
		).toBe("For a machine that should always be on: pl service install");
	});

	it("hidden under a service, in electron, or when a service owns the workspace", () => {
		expect(serviceHint({ platform: "win32", env: { PRISMALENS_RUN_MODE: "electron" }, serviceOwnsWorkspace: false })).toBeNull();
		expect(serviceHint({ platform: "linux", env: { PRISMALENS_SERVICE: "1" }, serviceOwnsWorkspace: false })).toBeNull();
		expect(serviceHint({ platform: "linux", env: { PRISMALENS_RUN_MODE: "electron" }, serviceOwnsWorkspace: false })).toBeNull();
		expect(serviceHint({ platform: "darwin", env: {}, serviceOwnsWorkspace: true })).toBeNull();
	});
});

describe("watchPairings", () => {
	it("the startup link redeemed -> report called once with \"Paired this machine's browser (<name>).\" and kind \"paired\"; advancing past expiresAt reports nothing more", () => {
		vi.useFakeTimers();
		try {
			const link = {
				id: "link-1",
				expiresAt: new Date(Date.now() + 60_000),
			};
			let storedListener:
				| ((event: { linkId: string; device: { name: string } }) => void)
				| null = null;
			const subscribe = (
				listener: (event: { linkId: string; device: { name: string } }) => void,
			) => {
				storedListener = listener;
			};
			const report = vi.fn();

			watchPairings(link, subscribe, report);

			expect(storedListener).not.toBeNull();
			storedListener!({
				linkId: "link-1",
				device: { name: "MacBook Pro" },
			});

			expect(report).toHaveBeenCalledTimes(1);
			expect(report).toHaveBeenCalledWith(
				"Paired this machine's browser (MacBook Pro).",
				"paired",
			);

			vi.advanceTimersByTime(120_000);
			expect(report).toHaveBeenCalledTimes(1);
		} finally {
			vi.useRealTimers();
		}
	});

	it("never redeemed -> after advancing to expiresAt, report called with the line starting \"The startup link expired unused.\" and kind \"expired\"", () => {
		vi.useFakeTimers();
		try {
			const link = {
				id: "link-1",
				expiresAt: new Date(Date.now() + 60_000),
			};
			const subscribe = vi.fn();
			const report = vi.fn();

			watchPairings(link, subscribe, report);

			expect(report).not.toHaveBeenCalled();

			vi.advanceTimersByTime(60_000);

			expect(report).toHaveBeenCalledTimes(1);
			expect(report).toHaveBeenCalledWith(
				"The startup link expired unused. `pl pair --operator` prints another.",
				"expired",
			);
		} finally {
			vi.useRealTimers();
		}
	});

	it("a redemption of a different link id -> \"A device paired: <name>.\" and the expiry line still fires later", () => {
		vi.useFakeTimers();
		try {
			const link = {
				id: "link-1",
				expiresAt: new Date(Date.now() + 60_000),
			};
			let storedListener:
				| ((event: { linkId: string; device: { name: string } }) => void)
				| null = null;
			const subscribe = (
				listener: (event: { linkId: string; device: { name: string } }) => void,
			) => {
				storedListener = listener;
			};
			const report = vi.fn();

			watchPairings(link, subscribe, report);

			expect(storedListener).not.toBeNull();
			storedListener!({
				linkId: "link-other",
				device: { name: "Pixel 9" },
			});

			expect(report).toHaveBeenCalledTimes(1);
			expect(report).toHaveBeenCalledWith(
				"A device paired: Pixel 9.",
				"paired",
			);

			vi.advanceTimersByTime(60_000);

			expect(report).toHaveBeenCalledTimes(2);
			expect(report).toHaveBeenLastCalledWith(
				"The startup link expired unused. `pl pair --operator` prints another.",
				"expired",
			);
		} finally {
			vi.useRealTimers();
		}
	});
});

describe("portFree", () => {
	it("listen a node:net server on 127.0.0.1 port 0, read its port, expect portFree false; close it, expect true", async () => {
		const server = createServer();
		await new Promise<void>((resolve) => {
			server.listen({ host: "127.0.0.1", port: 0 }, () => resolve());
		});

		const address = server.address();
		if (!address || typeof address === "string") {
			throw new Error("Unexpected address");
		}
		const port = address.port;

		const freeWhileListening = await portFree("127.0.0.1", port);
		expect(freeWhileListening).toBe(false);

		await new Promise<void>((resolve, reject) => {
			server.close((err) => (err ? reject(err) : resolve()));
		});

		const freeAfterClose = await portFree("127.0.0.1", port);
		expect(freeAfterClose).toBe(true);
	});
});

describe("portInUseLine", () => {
	it("exact strings for true and false", () => {
		expect(portInUseLine(3170, true)).toBe(
			"Port 3170 is in use by another PrismaLens. Stop it, or start this one on another port with --port.",
		);
		expect(portInUseLine(3170, false)).toBe(
			"Port 3170 is in use. Start on another port with --port.",
		);
	});

	it("tells the service, which takes no --port, how to move", () => {
		const move = "or move the service with: pl service install --port <number>";
		expect(portInUseLine(3170, true, true)).toBe(`Port 3170 is in use by another PrismaLens. Stop it, ${move}`);
		expect(portInUseLine(3170, false, true)).toBe(`Port 3170 is in use. Stop what uses it, ${move}`);
	});
});

describe("lanBindHost", () => {
	it("returns :: when IPv6 is available and 0.0.0.0 when not", () => {
		expect(lanBindHost(true)).toBe("::");
		expect(lanBindHost(false)).toBe("0.0.0.0");
	});
});

describe("hasIpv6", () => {
	it("returns false with IPv4 only fixture", () => {
		const interfaces: ReturnType<typeof import("node:os").networkInterfaces> = {
			eth0: [
				{
					address: "192.168.1.10",
					netmask: "255.255.255.0",
					family: "IPv4",
					mac: "00:00:00:00:00:00",
					internal: false,
					cidr: "192.168.1.10/24",
				},
			],
		};
		expect(hasIpv6(interfaces)).toBe(false);
	});

	it("returns true with IPv6 fixture", () => {
		const interfaces: ReturnType<typeof import("node:os").networkInterfaces> = {
			lo: [
				{
					address: "::1",
					netmask: "ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff",
					family: "IPv6",
					mac: "00:00:00:00:00:00",
					internal: true,
					cidr: "::1/128",
					scopeid: 0,
				},
			],
		};
		expect(hasIpv6(interfaces)).toBe(true);
	});

	it("returns false with empty interfaces fixture", () => {
		const interfaces: ReturnType<typeof import("node:os").networkInterfaces> = {};
		expect(hasIpv6(interfaces)).toBe(false);
	});
});

