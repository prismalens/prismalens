// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// install.sh settles the home and the install folder as homePaths() does (home-roots.json), and
// refuses the retired variable and overlapping roots before its lock, recovery or any download,
// with a 0.5.x home left byte for byte. Install and uninstall beside that home keep it whole.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, posix } from "node:path";
import { test } from "node:test";
import { homeRootCases } from "./home-roots.mjs";
import { inventory, makeLegacyHome } from "./legacy-home.mjs";
import { FAKE_CURL, INSTALLER, release, skip, UNAME } from "./sh-harness.mjs";

/** A fresh folder, spelled as sh sees it (/c/... under Git Bash). */
function workdir() {
	const dir = mkdtempSync(join(tmpdir(), "pl-home-roots-"));
	if (process.platform !== "win32") return { dir, sh: dir };
	const sh = spawnSync("sh", ["-c", 'cd "$1" && pwd', "_", dir], {
		encoding: "utf8",
	}).stdout.trim();
	return { dir, sh };
}

/** install.sh with only `env` and the fakes on PATH; every request it makes is logged. */
function installer(work, args, env) {
	const fake = join(work.dir, "fake");
	mkdirSync(fake, { recursive: true });
	writeFileSync(join(fake, "curl"), FAKE_CURL);
	writeFileSync(join(fake, "uname"), UNAME);
	for (const name of ["curl", "uname"]) chmodSync(join(fake, name), 0o755);
	const log = join(work.dir, "requests.log");
	writeFileSync(log, "");
	const run = spawnSync("sh", [INSTALLER, ...args], {
		encoding: "utf8",
		timeout: 30_000,
		env: {
			PATH: `${fake}${delimiter}${process.env.PATH}`,
			CI: "1",
			NO_COLOR: "1",
			FAKE_LOG: log,
			MIRROR_ROOT: join(work.dir, "mirror"),
			GITHUB_ROOT: join(work.dir, "github"),
			PRISMALENS_NO_MODIFY_PATH: "1",
			...env,
		},
	});
	return { ...run, requests: readFileSync(log, "utf8").trim() };
}

const ACTIONS = [
	["install", ["--version", "0.5.6", "--no-desktop"]],
	["uninstall", ["--uninstall"]],
];

for (const [action, args] of ACTIONS) {
	const work = workdir();
	for (const c of homeRootCases(work.sh, "linux")) {
		if (!c.message && action === "install") continue;
		test(`install.sh ${action}, against home-roots.json: ${c.name}`, {
			skip,
		}, () => {
			const run = installer(work, args, c.env);
			if (c.message) {
				assert.equal(run.status, 1, run.stderr);
				assert.ok(run.stderr.includes(c.message), run.stderr);
				assert.equal(run.requests, "", "a refused run downloaded");
				const install = (
					c.install ?? posix.join(work.sh, "data", "prismalens")
				).replace(work.sh, work.dir);
				assert.equal(
					existsSync(`${install}.lock`) || existsSync(install),
					false,
					"a refused run took the lock or made the install folder",
				);
			} else {
				assert.equal(run.status, 0, run.stderr);
				assert.ok(
					run.stderr.includes(`Your PrismaLens home is kept: ${c.home}`),
					run.stderr,
				);
			}
		});
	}
}

/** A 0.5.x home at <work>/user/.prismalens, the default for HOME=<work>/user. */
function withLegacyHome() {
	const work = workdir();
	const home = posix.join(work.sh, "user", ".prismalens");
	makeLegacyHome(join(work.dir, "user", ".prismalens"));
	const before = inventory(join(work.dir, "user", ".prismalens"));
	const kept = () =>
		assert.deepEqual(inventory(join(work.dir, "user", ".prismalens")), before);
	const env = {
		HOME: posix.join(work.sh, "user"),
		XDG_DATA_HOME: posix.join(work.sh, "data"),
		PRISMALENS_INSTALL_BIN_DIR: posix.join(work.sh, "bin"),
	};
	return { work, home, env, kept };
}

test("beside a 0.5.x home, an ordinary install and uninstall work and leave every byte of it", {
	skip,
}, () => {
	const { work, home, env, kept } = withLegacyHome();
	release(join(work.dir, "github"), "installed 0.5.6");
	const install = installer(work, ACTIONS[0][1], env);
	assert.equal(install.status, 0, install.stderr);
	assert.ok(existsSync(join(work.dir, "data", "prismalens", "receipt")));
	kept();
	const uninstall = installer(work, ACTIONS[1][1], env);
	assert.equal(uninstall.status, 0, uninstall.stderr);
	assert.ok(uninstall.stderr.includes(`Your PrismaLens home is kept: ${home}`));
	assert.equal(existsSync(join(work.dir, "data", "prismalens")), false);
	kept();
});

const REFUSALS = [
	[
		"PRISMALENS_WORKSPACE_DIR naming it",
		(home) => ({ PRISMALENS_WORKSPACE_DIR: home }),
		(home) =>
			`PRISMALENS_WORKSPACE_DIR was replaced by PRISMALENS_HOME in 0.6.0; set PRISMALENS_HOME=${home} (a 0.5.x workspace there is not opened by 0.6.0)`,
	],
	[
		"the install folder equal to it",
		(home) => ({ PRISMALENS_INSTALL_DIR: home }),
		(home) =>
			`PRISMALENS_HOME (${home}) and the install folder (${home}) overlap`,
	],
	[
		"the install folder inside it",
		(home) => ({ PRISMALENS_INSTALL_DIR: `${home}/runtime-root` }),
		(home) =>
			`PRISMALENS_HOME (${home}) and the install folder (${home}/runtime-root) overlap`,
	],
	[
		"it inside the install folder",
		(home) => ({ PRISMALENS_INSTALL_DIR: posix.dirname(home) }),
		(home) =>
			`PRISMALENS_HOME (${home}) and the install folder (${posix.dirname(home)}) overlap`,
	],
];

for (const [name, extra, message] of REFUSALS)
	for (const [action, args] of ACTIONS)
		test(`install.sh ${action} with ${name} is refused before its lock or any download, and the 0.5.x home keeps every byte`, {
			skip,
		}, () => {
			const { work, home, env, kept } = withLegacyHome();
			release(join(work.dir, "github"), "installed 0.5.6");
			const run = installer(work, args, { ...env, ...extra(home) });
			assert.equal(run.status, 1, run.stderr);
			assert.ok(run.stderr.includes(message(home)), run.stderr);
			assert.equal(run.requests, "");
			assert.equal(
				existsSync(join(work.dir, "data", "prismalens.lock")),
				false,
			);
			kept();
		});

test("install.sh refuses a PRISMALENS_HOME that is a link into the install folder", {
	skip:
		skip ||
		(process.platform === "win32" && "Git Bash copies instead of linking"),
}, () => {
	const work = workdir();
	const install = join(work.dir, "install");
	mkdirSync(join(install, "inner"), { recursive: true });
	symlinkSync(join(install, "inner"), join(work.dir, "home-link"));
	const run = installer(work, ["--uninstall"], {
		HOME: join(work.dir, "user"),
		PRISMALENS_HOME: join(work.dir, "home-link"),
		PRISMALENS_INSTALL_DIR: install,
	});
	assert.equal(run.status, 1, run.stderr);
	assert.ok(
		run.stderr.includes(
			`PRISMALENS_HOME (${join(work.dir, "home-link")}) and the install folder (${install}) overlap`,
		),
		run.stderr,
	);
});
