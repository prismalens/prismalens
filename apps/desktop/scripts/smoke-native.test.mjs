// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// The native smoke installs and uninstalls the app, so where PrismaLens is already installed it
// exits before it copies, removes, installs or launches anything (#1239).
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

const script = fileURLToPath(new URL("smoke-native.mjs", import.meta.url));
const preload = new URL(
	"__fixtures__/smoke-native-preload.mjs",
	import.meta.url,
).href;
const scratch = mkdtempSync(join(tmpdir(), "smoke-guard-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

// The hosted runner the Windows proofs require; a value of undefined leaves a variable unset.
const hosted = {
	GITHUB_ACTIONS: "true",
	RUNNER_ENVIRONMENT: "github-hosted",
};

function runScript(file, argsIn, platform, fake = {}) {
	const dir = mkdtempSync(join(scratch, `${platform}-`));
	const record = join(dir, "calls.json");
	const run = spawnSync(
		process.execPath,
		["--import", preload, file, ...argsIn(dir)],
		{
			cwd: dir,
			encoding: "utf8",
			timeout: 30_000,
			env: {
				...process.env,
				...hosted,
				VERIFY_RELEASE_SIGNING: undefined,
				ELECTRON_BUILDER_UPDATE_SIGN_KEY: undefined,
				FAKE_PLATFORM: platform,
				FAKE_RECORD: record,
				HOME: dir,
				USERPROFILE: dir,
				APPDATA: dir,
				LOCALAPPDATA: dir,
				XDG_DATA_HOME: dir,
				TEMP: dir,
				TMP: dir,
				TMPDIR: dir,
				...fake,
			},
		},
	);
	return {
		dir,
		outcome: {
			status: run.status,
			error: /^Error: (.*)$/m.exec(run.stderr)?.[1],
			calls: JSON.parse(readFileSync(record, "utf8")),
		},
	};
}

const runSmoke = (platform, installerName, fake) =>
	runScript(
		script,
		(dir) => [join(dir, installerName), join(dir, "o.png")],
		platform,
		fake,
	);

const smokeOverAnInstall = (platform, installerName) =>
	runSmoke(platform, installerName).outcome;

const powershellCall = (command) => [
	"execFileSync",
	process.platform === "win32" && process.env.SystemRoot
		? win32.join(
				process.env.SystemRoot,
				"System32",
				"WindowsPowerShell",
				"v1.0",
				"powershell.exe",
			)
		: "powershell.exe",
	["-NoProfile", "-NonInteractive", "-Command", command],
];
const appsAndFeaturesProbe = powershellCall(
	"$k = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall'; if (Test-Path $k) { Get-ChildItem $k | ForEach-Object { Get-ItemProperty $_.PSPath } | Where-Object { $_.DisplayName -like 'PrismaLens*' } | ForEach-Object { $_.DisplayName } }",
);

const refusal = (what) =>
	`${what} is already installed; remove it before running the smoke`;

describe("smoke-native.mjs where PrismaLens is already installed", () => {
	it("on macOS exits on /Applications/PrismaLens.app with no mount, copy, removal or launch", () => {
		expect(smokeOverAnInstall("darwin", "PrismaLens.dmg")).toStrictEqual({
			status: 1,
			error: refusal("/Applications/PrismaLens.app"),
			calls: [],
		});
	});

	it("on Windows exits after only the Apps & features query, with no installer launch or removal", () => {
		expect(smokeOverAnInstall("win32", "PrismaLens.exe")).toStrictEqual({
			status: 1,
			error: refusal("PrismaLens (Apps & features)"),
			calls: [appsAndFeaturesProbe],
		});
	});

	it("on Linux exits after only the dpkg-query probe, with no apt-get, sudo or removal", () => {
		expect(smokeOverAnInstall("linux", "PrismaLens.deb")).toStrictEqual({
			status: 1,
			error: refusal("prismalens-app"),
			calls: [
				[
					"spawnSync",
					"dpkg-query",
					// biome-ignore lint/suspicious/noTemplateCurlyInString: a dpkg-query format field
					["-W", "-f=${Status}", "prismalens-app"],
				],
			],
		});
	});
});

describe("smoke-native.mjs on a Windows account with no Uninstall key", () => {
	it("does not refuse: it goes on to the installer's version info and the foreign-folder install", () => {
		const { dir, outcome } = runSmoke("win32", "PrismaLens.exe", {
			FAKE_NO_UNINSTALL_KEY: "1",
		});
		const installer = join(dir, "PrismaLens.exe");
		// The run root's random name is read from the call; the root itself is gone by now.
		const foreign = String(outcome.calls[2]?.[2]?.[1]).slice("/D=".length);
		expect(dirname(dirname(foreign))).toBe(dir);
		expect(basename(dirname(foreign))).toMatch(
			/^prismalens-test-[A-Za-z0-9]{6}$/,
		);
		expect(basename(foreign)).toBe("foreign");
		expect(
			readdirSync(dir).filter((n) => n.startsWith("prismalens-test-")),
		).toStrictEqual([]);
		expect(outcome).toStrictEqual({
			status: 1,
			error: "preload: stopped at the first change",
			calls: [
				appsAndFeaturesProbe,
				powershellCall(
					`$v = (Get-Item '${installer}').VersionInfo; "$($v.ProductVersion)|$($v.FileVersion)|$($v.FileMajorPart).$($v.FileMinorPart).$($v.FileBuildPart).$($v.FilePrivatePart)"`,
				),
				["spawnSync", installer, ["/S", `/D=${foreign}`]],
			],
		});
	});
});

// Scratch APPDATA does not move the Start menu, so only a disposable hosted runner may run these.
const hostedOnly =
	"Windows desktop proofs require a GitHub-hosted runner; scratch APPDATA does not isolate Start menu shortcuts";
const proofs = [
	["smoke-native.mjs", (dir) => [join(dir, "PrismaLens.exe"), "o.png"]],
	["smoke-installed.mjs", (dir) => [join(dir, "PrismaLens.zip"), "o.png"]],
	["smoke-update.mjs", () => []],
	["smoke-desktop.mjs", (dir) => [join(dir, "o.png")]],
];
const elsewhere = [
	["CI alone", {}],
	["GitHub Actions with no runner environment", { GITHUB_ACTIONS: "true" }],
	[
		"a self-hosted runner",
		{ GITHUB_ACTIONS: "true", RUNNER_ENVIRONMENT: "self-hosted" },
	],
	[
		"a github-hosted runner environment outside GitHub Actions",
		{ RUNNER_ENVIRONMENT: "github-hosted" },
	],
];

describe.each(proofs)("%s on Windows", (name, args) => {
	it.each(elsewhere)("refuses before any process call under %s", (_, env) => {
		const file = fileURLToPath(new URL(name, import.meta.url));
		const { outcome } = runScript(file, args, "win32", {
			CI: "true",
			GITHUB_ACTIONS: undefined,
			RUNNER_ENVIRONMENT: undefined,
			...env,
		});
		expect(outcome).toStrictEqual({
			status: 1,
			error: hostedOnly,
			calls: [],
		});
	});
});
