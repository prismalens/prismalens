import "./lib/test-temp.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, win32 } from "node:path";
import { test } from "node:test";
import {
	checkStaged,
	legacyMessage,
	modeFor,
	nm01Expectation,
	parseSums,
	rowResult,
} from "./admission-row.mjs";

const sha = (text) => createHash("sha256").update(text).digest("hex");
const throws = (fn, message) => assert.throws(fn, { name: "Error", message });

test("parseSums accepts blank lines, binary markers and uppercase digests", () => {
	assert.deepEqual(
		parseSums(`\n${"A".repeat(64)}  *one file.zip\n${"b".repeat(64)}\ttwo\n\n`),
		{ "one file.zip": "a".repeat(64), two: "b".repeat(64) },
	);
});
test("parseSums rejects malformed nonblank lines", () => {
	throws(() => parseSums("bad line"), "malformed SHA256SUMS line: bad line");
});
test("checkStaged verifies the sums and exactly the requested real assets", (t) => {
	const dir = mkdtempSync(join(tmpdir(), "admission-row-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	writeFileSync(join(dir, "one"), "one contents");
	writeFileSync(join(dir, "two"), "two contents");
	const sumsText = `${sha("one contents")}  one\n${sha("two contents")}  two\n`;
	assert.deepEqual(
		checkStaged({ dir, sumsText, sumsSha256: sha(sumsText), files: ["one"] }),
		{ assets: { one: sha("one contents") } },
	);
	throws(
		() =>
			checkStaged({ dir, sumsText, sumsSha256: "wrong", files: ["absent"] }),
		`staged SHA256SUMS digest ${sha(sumsText)} != expected wrong`,
	);
	throws(
		() =>
			checkStaged({
				dir,
				sumsText,
				sumsSha256: sha(sumsText),
				files: ["absent"],
			}),
		"absent isn't listed in SHA256SUMS",
	);
	rmSync(join(dir, "two"));
	throws(
		() =>
			checkStaged({ dir, sumsText, sumsSha256: sha(sumsText), files: ["two"] }),
		"missing staged asset two",
	);
	writeFileSync(join(dir, "one"), "changed");
	throws(
		() =>
			checkStaged({ dir, sumsText, sumsSha256: sha(sumsText), files: ["one"] }),
		`staged asset one hash ${sha("changed")} != ${sha("one contents")}`,
	);
});
test("modeFor permits first support only", () => {
	assert.equal(modeFor(null), "first-support");
	throws(
		() => modeFor({ version: "0.6.0" }),
		"update mode is not built (#1402)",
	);
});
const row = { id: "installer/linux", owner: "installer", os: "linux" };
const checks = { install: "pass", boot: "pass", nm01: "pass" };
const input = {
	row,
	channel: "nightly",
	tag: "rehearsal-1",
	version: "0.6.0-nightly.1",
	sumsSha256: "abc",
	assets: { file: "def" },
	checks,
	run: { id: "123", attempt: 2 },
};
test("rowResult returns the exact passing record", () => {
	assert.deepEqual(rowResult(input), {
		schema: 1,
		row: row.id,
		owner: row.owner,
		os: row.os,
		channel: input.channel,
		tag: input.tag,
		version: input.version,
		mode: "first-support",
		source: null,
		target: { sums: "abc", assets: { file: "def" } },
		checks,
		result: "pass",
		run: { id: "123", attempt: 2 },
	});
});
test("rowResult reports the first failing check in install, boot, nm01 order", () => {
	throws(
		() =>
			rowResult({
				...input,
				checks: { install: "fail", boot: "fail", nm01: "fail" },
			}),
		"row installer/linux did not pass: install=fail",
	);
	throws(
		() =>
			rowResult({
				...input,
				checks: { install: "pass", boot: "fail", nm01: "fail" },
			}),
		"row installer/linux did not pass: boot=fail",
	);
	throws(
		() =>
			rowResult({
				...input,
				checks: { install: "pass", boot: "pass", nm01: "fail" },
			}),
		"row installer/linux did not pass: nm01=fail",
	);
});
test("NM-01 expectations use the exact legacy CLI message", () => {
	const home = "/scratch/legacy home";
	const message = `${home} holds a PrismaLens 0.5 workspace, which 0.6.0 doesn't open. Nothing was changed. To start fresh, move it aside with "pl reset --set-aside" (renames it to ${home}-0.5-<yyyymmdd>), or set PRISMALENS_HOME to another folder. To keep using it, install PrismaLens 0.5 again.`;
	assert.equal(legacyMessage(home), message);
	assert.deepEqual(nm01Expectation("cli", home), {
		exit: 1,
		stderr: `[error] ${message}`,
	});
	assert.deepEqual(nm01Expectation("desktop", home), {
		exit: 3,
		stderr: message,
	});
	throws(() => nm01Expectation("other", home), "unknown NM-01 kind other");
});

test("installer desktop detection distinguishes desktop zips from CLI archives", async () => {
	const { installerDesktop } = await import("./admission-row.mjs");
	assert.deepEqual(
		[
			installerDesktop({
				artifacts: [
					"prismalens-0.6.0-linux-x64.tar.gz",
					"PrismaLens-Linux-X64-unsigned.zip",
				],
			}),
			installerDesktop({
				artifacts: [
					"prismalens-0.6.0-darwin-arm64.tar.gz",
					"PrismaLens-macOS-ARM64-unsigned.zip",
				],
			}),
			installerDesktop({
				artifacts: [
					"prismalens-0.6.0-win32-x64.zip",
					"PrismaLens-Windows-X64-unsigned.zip",
				],
			}),
			installerDesktop({ artifacts: ["prismalens-0.6.0-win32-x64.zip"] }),
			installerDesktop({ artifacts: [] }),
		],
		[true, true, true, false, false],
	);
});
test("installed desktop executable paths follow each platform and XDG override", async () => {
	const { installedDesktopExe } = await import("./admission-row.mjs");
	const options = {
		home: "/home/user",
		xdgDataHome: "/data",
		localAppData: String.raw`C:\Users\user\AppData\Local`,
		version: "0.6.0",
	};
	assert.deepEqual(
		[
			installedDesktopExe("linux", options),
			installedDesktopExe("linux", { ...options, xdgDataHome: "" }),
			installedDesktopExe("darwin", options),
			installedDesktopExe("win32", options),
		],
		[
			join(options.xdgDataHome, "prismalens", "desktop", "app", "prismalens"),
			join(
				options.home,
				".local",
				"share",
				"prismalens",
				"desktop",
				"app",
				"prismalens",
			),
			join(
				options.home,
				"Applications",
				"PrismaLens.app",
				"Contents",
				"MacOS",
				"PrismaLens",
			),
			win32.join(
				options.localAppData,
				"prismalens",
				"desktop",
				options.version,
				"PrismaLens.exe",
			),
		],
	);
});
