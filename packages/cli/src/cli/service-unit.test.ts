// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { parseServiceUnit } from "@prismalens/config";
import { describe, expect, it } from "vitest";
import {
	activeProbe,
	buildPlan,
	renderLaunchdPlist,
	renderSystemdUnit,
	resolveLauncher,
	servicePath,
	steps,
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
			PRISMALENS_WORKSPACE_DIR: "/home/u/.prismalens",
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
		// CI is not carried (it also skips alert pulls in AlertPullService); the unit keeps its meaning as an off switch.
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
				PRISMALENS_LAUNCHER_DIR: "cache",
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
		expect(unit).toMatch(/Environment="PRISMALENS_LAUNCHER_DIR=(\/|[A-Z]:\\\\).*cache"/);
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
		expect(odd).toContain('Environment="PRISMALENS_WORKSPACE_DIR=/w/100%%"');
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
