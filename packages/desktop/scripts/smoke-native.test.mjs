// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// The native smoke installs and uninstalls the app, so where PrismaLens is already installed it
// exits before it copies, removes, installs or launches anything (#1239).
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

const script = fileURLToPath(new URL("smoke-native.mjs", import.meta.url));
const preload = new URL(
	"__fixtures__/smoke-native-preload.mjs",
	import.meta.url,
).href;
const scratch = mkdtempSync(join(tmpdir(), "smoke-guard-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function smokeOverAnInstall(platform, installerName) {
	const dir = mkdtempSync(join(scratch, `${platform}-`));
	const record = join(dir, "calls.json");
	const run = spawnSync(
		process.execPath,
		["--import", preload, script, join(dir, installerName), join(dir, "o.png")],
		{
			cwd: dir,
			encoding: "utf8",
			timeout: 30_000,
			env: {
				...process.env,
				FAKE_PLATFORM: platform,
				FAKE_RECORD: record,
				APPDATA: dir,
				LOCALAPPDATA: dir,
				XDG_DATA_HOME: dir,
				TEMP: dir,
				TMP: dir,
				TMPDIR: dir,
			},
		},
	);
	return {
		status: run.status,
		error: /^Error: (.*)$/m.exec(run.stderr)?.[1],
		calls: JSON.parse(readFileSync(record, "utf8")),
	};
}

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
			calls: [
				[
					"execFileSync",
					"powershell",
					[
						"-NoProfile",
						"-NonInteractive",
						"-Command",
						"Get-ChildItem 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall' | ForEach-Object { Get-ItemProperty $_.PSPath } | Where-Object { $_.DisplayName -like 'PrismaLens*' } | ForEach-Object { $_.DisplayName }",
					],
				],
			],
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
