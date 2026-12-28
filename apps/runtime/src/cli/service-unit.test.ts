// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { spawnSync } from "node:child_process";
import {
	appendFileSync,
	closeSync,
	existsSync,
	linkSync,
	mkdirSync,
	mkdtempSync,
	openSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
	writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parseServiceUnit } from "../host/config/index.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	activeProbe,
	buildPlan,
	renderLaunchdPlist,
	renderSystemdUnit,
	resolveLauncher,
	servicePath,
	steps,
	windowsPathProblem,
	windowsProgram,
	windowsServicePath,
	windowsTaskName,
	windowsUnit,
} from "./service-unit.js";

const plan = buildPlan({
	launcher: "/home/u/.local/bin/pl",
	workspace: "/home/u/.prismalens",
	port: 3170,
	path: "/home/u/.local/bin:/usr/bin",
	env: { PRISMALENS_ALLOWED_HOSTS: "box.tailnet", PRISMALENS_AUTH_SECRET: "never" },
});

describe("buildPlan", () => {
	it("runs pl up without a browser and carries only non-secret settings", () => {
		expect(plan.program).toEqual(["/home/u/.local/bin/pl", "up", "--no-open"]);
		expect(plan.env).toEqual({
			PATH: "/home/u/.local/bin:/usr/bin",
			PRISMALENS_HOME: "/home/u/.prismalens",
			PRISMALENS_PORT: "3170",
			PRISMALENS_SERVICE: "1",
			PRISMALENS_ALLOWED_HOSTS: "box.tailnet",
		});
		expect(plan.logPath).toBe("/home/u/.prismalens/logs/service.log");
	});

	it("normalizes set DO_NOT_TRACK to 1 beside PRISMALENS_TELEMETRY, drops unset values, and turns CI into PRISMALENS_TELEMETRY=off (#1243)", () => {
		const off = (env: NodeJS.ProcessEnv) =>
			buildPlan({ launcher: "/bin/pl", workspace: "/w", port: 1, path: "/bin", env }).env;
		expect(off({ PRISMALENS_TELEMETRY: "off", DO_NOT_TRACK: "1" })).toMatchObject({
			PRISMALENS_TELEMETRY: "off",
			DO_NOT_TRACK: "1",
		});
		expect(off({ DO_NOT_TRACK: "true" }).DO_NOT_TRACK).toBe("1");
		expect(off({ DO_NOT_TRACK: "1\n" }).DO_NOT_TRACK).toBe("1");
		expect(Object.keys(off({ DO_NOT_TRACK: "0" }))).not.toContain("DO_NOT_TRACK");
		expect(Object.keys(off({ DO_NOT_TRACK: "false" }))).not.toContain("DO_NOT_TRACK");
		expect(Object.keys(off({ DO_NOT_TRACK: "off" }))).not.toContain("DO_NOT_TRACK");
		expect(Object.keys(off({ DO_NOT_TRACK: "" }))).not.toContain("DO_NOT_TRACK");
		// CI is not carried; the unit keeps its meaning as an off switch.
		const ci = off({ CI: "true", PRISMALENS_TELEMETRY: "internal" });
		expect(ci.PRISMALENS_TELEMETRY).toBe("off");
		expect(Object.keys(ci)).not.toContain("CI");
		const ciOnly = off({ CI: "1" });
		expect(ciOnly.PRISMALENS_TELEMETRY).toBe("off");
		expect(Object.keys(ciOnly)).not.toContain("CI");
	});

	it("carries the launcher's proxy, CA file and cache dir, never a credential (#717)", () => {
		const net = buildPlan({
			launcher: "/usr/local/bin/pl",
			workspace: "/w",
			port: 1,
			path: "/bin",
			env: {
				HTTPS_PROXY: "http://alice:pr0xy-S3CRET@proxy.corp:3128",
				no_proxy: "localhost,.corp",
				NODE_EXTRA_CA_CERTS: "certs/corp.pem",
				PRISMALENS_INSTALL_DIR: "cache",
				PRISMALENS_RELEASE_BASE_URL: "https://bot:t0ken-S3CRET@artifactory.corp/artifactory/prismalens",
			},
		});
		const unit = renderSystemdUnit(net);
		expect(unit).toContain('Environment="HTTPS_PROXY=http://proxy.corp:3128"');
		expect(unit).toContain('Environment="NO_PROXY=localhost,.corp"');
		expect(unit).toContain(
			'Environment="PRISMALENS_RELEASE_BASE_URL=https://artifactory.corp/artifactory/prismalens"',
		);
		expect(unit).toMatch(/Environment="NODE_EXTRA_CA_CERTS=(\/|[A-Z]:\\\\).*corp\.pem"/);
		expect(unit).toMatch(/Environment="PRISMALENS_INSTALL_DIR=(\/|[A-Z]:\\\\).*cache"/);
		expect(unit).not.toContain("S3CRET");
		expect(net.warnings).toHaveLength(2);
		expect(net.warnings[0]).toMatch(/^PRISMALENS_RELEASE_BASE_URL holds a user and password; the service gets https:\/\/artifactory\.corp\/artifactory\/prismalens without them/);
		expect(net.warnings.join(" ")).not.toContain("S3CRET");
	});

	it("leaves out a proxy URL that does not parse, since it may hold a password, and never prints it (#717)", () => {
		const bad = buildPlan({
			launcher: "/usr/local/bin/pl",
			workspace: "/w",
			port: 1,
			path: "/bin",
			env: { HTTPS_PROXY: "http://alice:pr0xy-S3CRET@proxy.corp:bad" },
		});
		const unit = renderSystemdUnit(bad);
		expect(unit).not.toContain("S3CRET");
		expect(unit).not.toContain("HTTPS_PROXY");
		expect(renderLaunchdPlist(bad, "/Users/u")).not.toContain("S3CRET");
		expect(bad.warnings).toEqual([
			"HTTPS_PROXY is not a valid URL, so the service does not get it; its value is not shown, since it may hold a password.",
		]);
	});

	it("runs pl up --tailscale-serve when installed with it (#765)", () => {
		const served = buildPlan({
			launcher: "/pl",
			workspace: "/w",
			port: 1,
			path: "/bin",
			tailscaleServe: true,
		});
		expect(served.program).toEqual(["/pl", "up", "--no-open", "--tailscale-serve"]);
	});

	it("includes --lan when built with lan: true and omits it without", () => {
		const withLan = buildPlan({
			launcher: "/pl",
			workspace: "/w",
			port: 1,
			path: "/bin",
			lan: true,
		});
		expect(withLan.program).toContain("--lan");

		const withoutLan = buildPlan({
			launcher: "/pl",
			workspace: "/w",
			port: 1,
			path: "/bin",
		});
		expect(withoutLan.program).not.toContain("--lan");
	});
});

describe("resolveLauncher", () => {
	it("uses the installer's wrapper, which survives upgrades", () => {
		expect(
			resolveLauncher({ channel: "installer", argv1: "/x/runtime/0.5.1/bin/pl", installerBinDir: "/home/u/.local/bin" }),
		).toBe("/home/u/.local/bin/pl");
	});
	it("uses the pl that was run on every other channel", () => {
		expect(resolveLauncher({ channel: "npm", argv1: "/usr/local/bin/pl", installerBinDir: null })).toBe(
			"/usr/local/bin/pl",
		);
	});
	it("uses npm's launcher, not the cached runtime it started", () => {
		expect(
			resolveLauncher({
				channel: "npm",
				argv1: "/home/u/.local/share/prismalens/npm/0.5.6/app/dist/bin/prismalens.js",
				installerBinDir: null,
				npmLauncher: "/usr/local/bin/pl",
			}),
		).toBe("/usr/local/bin/pl");
		expect(
			resolveLauncher({ channel: "installer", argv1: "/x/pl", installerBinDir: "/b", npmLauncher: "/usr/local/bin/pl" }),
		).toBe("/b/pl");
	});
});

describe("servicePath", () => {
	it("keeps the shell's order, adds node's dir, drops relative and repeated entries", () => {
		expect(servicePath("/a:.:/usr/bin:/a", "/n/bin/node")).toBe(
			"/a:/usr/bin:/n/bin:/opt/homebrew/bin:/usr/local/bin:/bin",
		);
	});
});

describe("renderSystemdUnit", () => {
	const unit = renderSystemdUnit(plan);
	it("restarts on failure, treats SIGTERM's 143 as success and appends to the log", () => {
		expect(unit).toContain('ExecStart="/home/u/.local/bin/pl" "up" "--no-open"');
		expect(unit).toContain("SuccessExitStatus=143");
		expect(unit).toContain("Restart=on-failure");
		expect(unit).toContain("StandardOutput=append:/home/u/.prismalens/logs/service.log");
		expect(unit).toContain("WantedBy=default.target");
	});
	it("round-trips the workspace and port", () => {
		expect(parseServiceUnit(unit, "/u")).toEqual({ unitPath: "/u", workspace: "/home/u/.prismalens", port: 3170 });
	});
	it("escapes systemd specifiers", () => {
		const odd = renderSystemdUnit(buildPlan({ ...basics, workspace: "/w/100%" }));
		expect(odd).toContain('Environment="PRISMALENS_HOME=/w/100%%"');
	});
});

const basics = { launcher: "/pl", workspace: "/w", port: 3001, path: "/usr/bin" };

describe("renderLaunchdPlist", () => {
	const plist = renderLaunchdPlist(plan, "/Users/u");
	it("keeps the job alive only after a failed exit", () => {
		expect(plist).toContain("<key>SuccessfulExit</key>\n    <false/>");
		expect(plist).toContain("<string>--no-open</string>");
	});
	it("round-trips the workspace and port, XML-escaped", () => {
		const odd = renderLaunchdPlist(buildPlan({ ...basics, workspace: "/w/a&b" }), "/Users/u");
		expect(odd).toContain("<string>/w/a&amp;b</string>");
		expect(parseServiceUnit(odd, "/p")?.workspace).toBe("/w/a&b");
	});
});

describe("activeProbe", () => {
	it("asks systemd whether the unit runs, and launchd whether it is loaded", () => {
		expect(activeProbe("systemd", 1000)).toEqual(["systemctl", "--user", "is-active", "--quiet", "prismalens.service"]);
		expect(activeProbe("launchd", 501)).toEqual(["launchctl", "print", "gui/501/io.prismalens.server"]);
	});
});

describe("steps", () => {
	it("enables and starts a systemd unit, and removal tolerates a unit that isn't loaded", () => {
		expect(steps("systemd", "start", "/u", 1000).map((s) => s.argv.join(" "))).toEqual([
			"systemctl --user daemon-reload",
			"systemctl --user enable prismalens.service",
			"systemctl --user reset-failed prismalens.service",
			"systemctl --user restart prismalens.service",
		]);
		expect(steps("systemd", "remove", "/u", 1000)[0].optional).toBe(true);
	});
	it("bootstraps a launchd agent in the user's gui domain", () => {
		expect(steps("launchd", "start", "/p.plist", 501).at(-1)?.argv).toEqual([
			"launchctl",
			"bootstrap",
			"gui/501",
			"/p.plist",
		]);
		expect(steps("launchd", "restart", "/p.plist", 501)[0].argv).toEqual([
			"launchctl",
			"kickstart",
			"-k",
			"gui/501/io.prismalens.server",
		]);
	});
});

describe("parseServiceUnit", () => {
	it("undoes systemd's %% escape", () => {
		const unit = renderSystemdUnit(buildPlan({ ...basics, workspace: "/w/100%" }));
		expect(parseServiceUnit(unit, "/u")?.workspace).toBe("/w/100%");
	});
});

const CAP = 8 * 1024 * 1024;

/** An Exec line's argv as systemd builds it: quotes, `%%`, `$$` and `${}` expansion. */
function systemdArgv(line: string): string[] {
	const words = [...line.matchAll(/"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|(\S+)/g)].map(
		(m) => (m[1] ?? m[2])?.replace(/\\(.)/g, "$1") ?? m[3],
	);
	const prefix = /^[-+!:@]*/.exec(words[0] ?? "")?.[0] ?? "";
	if (words.length) words[0] = words[0].slice(prefix.length);
	return words.map((word) => {
		const specified = word.replace(/%%|%./g, (m) => (m === "%%" ? "%" : "<specifier>"));
		if (prefix.includes(":")) return specified;
		if (/^\$(?!\$)/.test(specified)) return "";
		return specified.replace(/\$\$|\$\{[^}]*\}/g, (m) => (m === "$$" ? "$" : ""));
	});
}

const preLines = (unit: string) =>
	unit.split("\n").filter((l) => l.startsWith("ExecStartPre=")).map((l) => l.slice("ExecStartPre=".length));

// The unit is Linux's: GNU stat. Git for Windows ships the same tools.
const gitSh = join(process.env.ProgramFiles ?? "C:\\Program Files", "Git", "bin", "sh.exe");
const SH =
	process.platform === "linux" ? "/bin/sh" : process.platform === "win32" && existsSync(gitSh) ? gitSh : null;

describe("service log prelude (#1487)", () => {
	it("is one systemd ExecStartPre, ahead of ExecStart, that sizes with stat -c and keeps the append", () => {
		const unit = renderSystemdUnit(plan);
		const pre = preLines(unit);
		expect(pre).toHaveLength(1);
		expect(unit.indexOf("ExecStartPre=")).toBeLessThan(unit.indexOf("ExecStart="));
		expect(pre[0]).toContain("stat -c %%s");
		const argv = systemdArgv(pre[0]);
		expect(argv.slice(0, 2)).toEqual(["/bin/sh", "-c"]);
		expect(argv[2]).toContain("tail -c 8388608");
		expect(argv[2]).not.toContain(plan.logPath);
		expect(argv.slice(3)).toContain(plan.logPath);
		expect(unit).toContain(`StandardOutput=append:${plan.logPath}`);
		expect(unit).toContain(`StandardError=append:${plan.logPath}`);
	});

	it("runs ahead of PrismaLens in the launchd agent, with stat -f and the log path as an argument", () => {
		const odd = buildPlan({ ...basics, workspace: "/w/a&b $(id)" });
		const array = /<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(
			renderLaunchdPlist(odd, "/Users/u"),
		)?.[1];
		const args = [...(array ?? "").matchAll(/<string>([\s\S]*?)<\/string>/g)].map((m) =>
			m[1].replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&"),
		);
		expect(args.slice(0, 2)).toEqual(["/bin/sh", "-c"]);
		expect(args[2]).toContain("stat -f %z");
		expect(args[2]).toContain("tail -c 8388608");
		expect(args[2]).toMatch(/exec "\$@"$/);
		expect(args[2]).not.toContain(odd.logPath);
		expect(args.slice(3)).toContain(odd.logPath);
		expect(args.slice(-odd.program.length)).toEqual(odd.program);
	});

	describe.skipIf(!SH)("run under sh (skipped: needs Linux, or Git for Windows' sh; macOS stat has no -c)", () => {
		let root: string;
		let log: string;
		let argv: string[];
		beforeEach(() => {
			root = mkdtempSync(join(tmpdir(), "pl-prelude-"));
			const workspace = join(root, "it's $(touch pwned) ${HOME} 100%").replaceAll("\\", "/");
			mkdirSync(join(workspace, "logs"), { recursive: true });
			const odd = buildPlan({ ...basics, workspace });
			log = odd.logPath;
			argv = systemdArgv(preLines(renderSystemdUnit(odd))[0] ?? "");
		});
		afterEach(() => rmSync(root, { recursive: true, force: true }));

		const start = () => {
			expect(argv[0]).toBe("/bin/sh");
			const run = spawnSync(SH as string, argv.slice(1), { cwd: root, encoding: "utf8", timeout: 20_000 });
			expect({ status: run.status, stderr: run.stderr }).toEqual({ status: 0, stderr: "" });
		};

		it("stays bounded through a crash loop and retains the last failure", () => {
			const seed = Buffer.alloc(CAP + 4096, "s");
			seed.write("oldest");
			seed.write("seed end\n", seed.length - 9);
			writeFileSync(log, seed);
			const inode = statSync(log, { bigint: true }).ino;

			start();
			expect(statSync(log).size).toBe(0);
			expect(statSync(log, { bigint: true }).ino).toBe(inode);
			expect(readFileSync(`${log}.1`).equals(seed.subarray(4096))).toBe(true);

			for (const n of [1, 2, 3]) {
				appendFileSync(log, `crash ${n}\n`);
				start();
			}
			expect(readFileSync(log, "utf8")).toBe("crash 1\ncrash 2\ncrash 3\n");

			const flood = Buffer.concat([Buffer.alloc(CAP, "f"), Buffer.from("last failure\n")]);
			appendFileSync(log, flood);
			start();
			expect(statSync(log).size).toBe(0);
			expect(statSync(`${log}.1`).size).toBe(CAP);
			expect(
				readFileSync(`${log}.1`).equals(Buffer.concat([Buffer.from("crash 1\ncrash 2\ncrash 3\n"), flood]).subarray(-CAP)),
			).toBe(true);
			expect(existsSync(join(root, "pwned"))).toBe(false);
		}, 60_000);

		it("truncates in place under an open append descriptor", () => {
			writeFileSync(log, Buffer.alloc(CAP + 1, "s"));
			const fd = openSync(log, "a");
			try {
				start();
				writeSync(fd, "after");
			} finally {
				closeSync(fd);
			}
			expect(readFileSync(log, "utf8")).toBe("after");
		}, 30_000);

		it("leaves a log of exactly 8 MiB alone", () => {
			writeFileSync(log, Buffer.alloc(CAP, "s"));
			start();
			expect(statSync(log).size).toBe(CAP);
			expect(existsSync(`${log}.1`)).toBe(false);
		}, 30_000);

		it("exits 0 without writing through a service.log.1 hardlinked to another file (#1487)", () => {
			const outside = join(root, "outside.log");
			writeFileSync(outside, "theirs");
			linkSync(outside, `${log}.1`);
			writeFileSync(log, Buffer.alloc(CAP + 1, "s"));
			start();
			expect(readFileSync(outside, "utf8")).toBe("theirs");
		}, 30_000);

		it("exits 0 without touching an oversized service.log behind a linked logs directory (#1487)", () => {
			const outside = join(root, "outside");
			mkdirSync(outside);
			const content = Buffer.alloc(CAP + 1, "t");
			writeFileSync(join(outside, "service.log"), content);
			rmSync(dirname(log), { recursive: true });
			symlinkSync(outside, dirname(log), "junction");
			start();
			expect(statSync(join(outside, "service.log")).size).toBe(CAP + 1);
			expect(readFileSync(join(outside, "service.log")).equals(content)).toBe(true);
			expect(readdirSync(outside)).toEqual(["service.log"]);
		}, 30_000);

		it("exits 0 on a first start, before there is a log", () => {
			start();
			expect(existsSync(`${log}.1`)).toBe(false);
		}, 30_000);
	});
});

describe("the Windows service file", () => {
	const base = {
		argv1: "C:\\s\\current\\app\\dist\\bin\\prismalens.js",
		execPath: "C:\\s\\node.exe",
		installerBinDir: null,
		exists: () => false,
	};

	it("stores a pl that survives an upgrade: the wrapper, npm's launcher with its Node, or Scoop's current", () => {
		expect(windowsProgram({ ...base, channel: "installer", installerBinDir: "C:\\b" })).toEqual(["C:\\b\\pl.cmd"]);
		expect(
			windowsProgram({ ...base, channel: "npm", npmLauncher: "C:\\g\\pl.js", npmLauncherNode: "C:\\n\\node.exe" }),
		).toEqual(["C:\\n\\node.exe", "C:\\g\\pl.js"]);
		const shim = "C:\\s\\current\\bin\\pl.cmd";
		expect(windowsProgram({ ...base, channel: "scoop", exists: (p) => p === shim })).toEqual([shim]);
		expect(windowsProgram({ ...base, channel: "scoop" })).toEqual([base.execPath, base.argv1]);
	});

	it("keeps absolute PATH folders once and adds Node's and System32", () => {
		expect(windowsServicePath("C:\\a;.\\bin;;C:\\a", "C:\\n\\node.exe", { SystemRoot: "C:\\W" })).toBe(
			"C:\\a;C:\\n;C:\\W\\System32",
		);
	});

	it("names the task after the account, without characters a task name can't hold", () => {
		expect(windowsTaskName({ USERDOMAIN: "PC", USERNAME: "me:x" })).toBe("PrismaLens-PC-me_x");
	});

	it("refuses a % that cmd.exe would expand, and only there", () => {
		expect(windowsPathProblem(["C:\\b\\pl.cmd"], "C:\\100%")).toContain("C:\\100%");
		expect(windowsPathProblem(["C:\\n\\node.exe", "C:\\g\\pl.js"], "C:\\100%")).toBeNull();
		expect(windowsPathProblem(["C:\\b\\pl.cmd"], "C:\\ok")).toBeNull();
	});

	it("carries pl up's flags and environment, and logs in the workspace", () => {
		const workspace = "C:\\w s";
		const lan = buildPlan({ launcher: "C:\\b\\pl.cmd", workspace, port: 3170, path: "C:\\a", lan: true });
		expect(windowsUnit(lan, { task: "T", token: "k", program: ["C:\\b\\pl.cmd"], workspace, port: 3170 })).toEqual({
			manager: "schtasks",
			task: "T",
			token: "k",
			program: ["C:\\b\\pl.cmd"],
			workspace,
			port: 3170,
			args: ["up", "--no-open", "--lan"],
			env: { PATH: "C:\\a", PRISMALENS_HOME: workspace, PRISMALENS_PORT: "3170", PRISMALENS_SERVICE: "1" },
			logPath: "C:\\w s\\logs\\service.log",
		});
	});
});
