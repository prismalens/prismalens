// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import "../lib/test-temp.mjs";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { homeRootCases } from "./home-roots.mjs";
import { copyLegacyHome, inventory } from "./legacy-home-from-release.mjs";

const INSTALLER = fileURLToPath(new URL("./install.sh", import.meta.url));
const HOME_ROOTS_JSON = fileURLToPath(
	new URL("./home-roots.json", import.meta.url),
);
const WIN = process.platform === "win32";
const scratch = mkdtempSync(join(tmpdir(), "pl-home0-sh-"));
after(() => {
	rmSync(scratch, { recursive: true, force: true });
});

function findSh() {
	let candidates = ["sh"];
	if (WIN) {
		const where = spawnSync("where.exe", ["sh"], {
			encoding: "utf8",
			windowsHide: true,
		});
		const fromPath =
			where.status === 0
				? where.stdout
						.trim()
						.split(/\r?\n/)
						.map((s) => s.trim())
						.filter(Boolean)
				: [];
		candidates = [
			...fromPath,
			"C:\\Program Files\\Git\\bin\\sh.exe",
			"C:\\Program Files\\Git\\usr\\bin\\sh.exe",
		];
	}
	for (const sh of candidates) {
		const r = spawnSync(
			sh,
			["-c", "command -v tar >/dev/null && command -v sha256sum >/dev/null"],
			{
				env: WIN ? { PATH: "/usr/bin:/bin" } : undefined,
				encoding: "utf8",
				windowsHide: true,
			},
		);
		if (r.status === 0) return sh;
	}
	return null;
}

const SH = findSh();
const shSkip = SH
	? false
	: "needs sh with tar and sha256sum (covered by CI: ci.yml lint ubuntu-latest)";
const legacyHomeSkip = process.env.PRISMALENS_LEGACY_HOME
	? false
	: "PRISMALENS_LEGACY_HOME unset (no built 0.5.x release home; covered by CI: ci.yml lint ubuntu-latest)";

const toShPath = (p) =>
	WIN
		? p
				.replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`)
				.replaceAll("\\", "/")
		: p;

const fromShPath = (p) =>
	WIN && /^\/([a-zA-Z])(\/|$)/.test(p)
		? `${p[1].toUpperCase()}:${p.slice(2).replaceAll("/", "\\")}`
		: p;

function makeTools(dir, mirrorDir, logFile) {
	const tools = join(dir, "tools");
	mkdirSync(tools, { recursive: true });
	writeFileSync(
		join(tools, "uname"),
		'#!/bin/sh\nif [ "$1" = -m ]; then echo x86_64; else echo Linux; fi\n',
	);
	chmodSync(join(tools, "uname"), 0o755);
	writeFileSync(
		join(tools, "curl"),
		`#!/bin/sh
printf '%s\\n' "$*" >> "${toShPath(logFile)}"
out=""
url=""
while [ $# -gt 0 ]; do
  case "$1" in
    -o) out=$2; shift 2 ;;
    http://*|https://*|file://*) url=$1; shift ;;
    *) shift ;;
  esac
done
rel=\${url#https://downloads.prismalens.io/}
rel=\${rel#https://github.com/prismalens/prismalens/releases/download/}
src="${toShPath(mirrorDir)}/$rel"
[ -f "$src" ] || exit 22
if [ -n "$out" ]; then cp "$src" "$out"; else cat "$src"; fi
`,
	);
	chmodSync(join(tools, "curl"), 0o755);
	return tools;
}

function buildRelease(mirrorDir, version = "0.6.0") {
	const top = `prismalens-${version}-linux-x64`;
	const stage = mkdtempSync(join(scratch, "rel-stage-"));
	mkdirSync(join(stage, top, "bin"), { recursive: true });
	for (const name of ["pl", "prismalens"]) {
		writeFileSync(
			join(stage, top, "bin", name),
			`#!/bin/sh\necho "${version}"\n`,
		);
		chmodSync(join(stage, top, "bin", name), 0o755);
	}
	const outDir = join(mirrorDir, `v${version}`);
	mkdirSync(outDir, { recursive: true });
	const archive = `${top}.tar.gz`;
	const archivePath = join(outDir, archive);
	execFileSync(
		SH,
		[
			"-c",
			`tar -czf "${toShPath(archivePath)}" -C "${toShPath(stage)}" "${top}"`,
		],
		{ windowsHide: true },
	);
	const sum = createHash("sha256")
		.update(readFileSync(archivePath))
		.digest("hex");
	writeFileSync(join(outDir, "SHA256SUMS"), `${sum}  ${archive}\n`);
	rmSync(stage, { recursive: true, force: true });
}

function runInstaller(args, extraEnv, toolsDir) {
	const env = {
		PATH: `${toShPath(toolsDir)}:/usr/bin:/bin`,
		NO_COLOR: "1",
		CI: "1",
		PRISMALENS_NO_MODIFY_PATH: "1",
		PRISMALENS_DESKTOP: "0",
		PRISMALENS_VERSION: "0.6.0",
		PRISMALENS_RELEASE_BASE_URL:
			"https://github.com/prismalens/prismalens/releases/download",
		...extraEnv,
	};
	return spawnSync(SH, [toShPath(INSTALLER), ...args], {
		env,
		encoding: "utf8",
		timeout: 30_000,
		windowsHide: true,
	});
}

const rootForCases = toShPath(join(scratch, "matrix-cases"));
const cases = homeRootCases(rootForCases, "linux");

test("home-roots.json holds 9 cases and homeRootCases returns the 8 unix and 8 win32 cases", () => {
	const rawJson = JSON.parse(readFileSync(HOME_ROOTS_JSON, "utf8"));
	const jsonEntries = Array.isArray(rawJson) ? rawJson : rawJson.cases;
	const idsFor = (os) =>
		jsonEntries
			.filter((e) => !e.platforms || e.platforms.includes(os))
			.map((e) => e.id ?? e.name ?? "");
	const expectedUnix = idsFor("unix");
	const expectedWin32 = idsFor("win32");

	assert.equal(jsonEntries.length, 9);
	assert.equal(expectedUnix.length, 8);
	assert.equal(expectedWin32.length, 8);
	assert.deepEqual(
		cases.map((c) => c.name),
		expectedUnix,
	);
	assert.deepEqual(
		homeRootCases(rootForCases, "win32").map((c) => c.name),
		expectedWin32,
	);
});

for (const c of cases) {
	if (c.message) {
		for (const [action, args] of [
			["install", []],
			["uninstall", ["--uninstall"]],
		]) {
			test(`install.sh ${action} refuses ${c.name} before lock, install dir creation, or curl`, {
				skip: shSkip,
			}, () => {
				const work = mkdtempSync(join(scratch, "case-"));
				const mirror = join(work, "mirror");
				const curlLog = join(work, "curl.log");
				const tools = makeTools(work, mirror, curlLog);
				const caseRoot = toShPath(work);
				const concrete = homeRootCases(caseRoot, "linux").find(
					(x) => x.name === c.name,
				);
				const installFs = fromShPath(concrete.install);
				const lockFs = `${installFs}.lock`;

				const r = runInstaller(
					args,
					{
						HOME: concrete.user,
						XDG_DATA_HOME: `${caseRoot}/data`,
						PRISMALENS_INSTALL_BIN_DIR: `${caseRoot}/bin`,
						...concrete.env,
					},
					tools,
				);
				assert.equal(r.status, 1, r.stderr);
				assert.ok(
					r.stderr.includes(`  ✘ ${concrete.installerMessage}`),
					`expected "  ✘ ${concrete.installerMessage}" in stderr:\n${r.stderr}`,
				);
				assert.equal(existsSync(curlLog), false);
				assert.equal(existsSync(lockFs), false);
				assert.equal(existsSync(installFs), false);
			});
		}
	} else {
		test(`install.sh install and --uninstall succeed for ${c.name} and keep a 0.5.x home intact`, {
			skip: shSkip || legacyHomeSkip,
		}, () => {
			const work = mkdtempSync(join(scratch, "ok-"));
			const mirror = join(work, "mirror");
			const curlLog = join(work, "curl.log");
			const tools = makeTools(work, mirror, curlLog);
			buildRelease(mirror, "0.6.0");
			const caseRoot = toShPath(work);
			const concrete = homeRootCases(caseRoot, "linux").find(
				(x) => x.name === c.name,
			);
			const homeFs = fromShPath(concrete.home);
			mkdirSync(homeFs, { recursive: true });
			copyLegacyHome(homeFs);
			const before = inventory(homeFs);

			const env = {
				HOME: concrete.user,
				XDG_DATA_HOME: `${caseRoot}/data`,
				PRISMALENS_INSTALL_BIN_DIR: `${caseRoot}/bin`,
				...concrete.env,
			};
			const inst = runInstaller([], env, tools);
			assert.equal(inst.status, 0, inst.stderr);
			assert.deepEqual(inventory(homeFs), before);

			const un = runInstaller(["--uninstall"], env, tools);
			assert.equal(un.status, 0, un.stderr);
			assert.deepEqual(inventory(homeFs), before);
			const nonEmpty = un.stderr
				.trimEnd()
				.split(/\r?\n/)
				.map((l) => l.trim())
				.filter(Boolean);
			assert.ok(
				nonEmpty.some(
					(l) => l === `Your PrismaLens home is kept: ${concrete.home}`,
				),
				`expected "Your PrismaLens home is kept: ${concrete.home}" in:\n${un.stderr}`,
			);
			assert.equal(un.stderr.includes("Your workspace is kept"), false);
			assert.equal(dirname(INSTALLER).endsWith("install"), true);
		});
	}
}

test("install.sh refuses a symlink PRISMALENS_HOME pointing inside I (skipped on Windows/Git Bash: POSIX symlink check; CI: ci.yml lint ubuntu-latest)", {
	skip:
		WIN || shSkip
			? "POSIX symlink check skipped on Windows (covered by CI: ci.yml lint ubuntu-latest)"
			: false,
}, () => {
	const work = mkdtempSync(join(scratch, "symlink-"));
	const mirror = join(work, "mirror");
	const curlLog = join(work, "curl.log");
	const tools = makeTools(work, mirror, curlLog);
	const installDir = join(work, "install");
	const target = join(installDir, "sub");
	const linkHome = join(work, "link-home");
	mkdirSync(target, { recursive: true });
	symlinkSync(target, linkHome);

	const r = runInstaller(
		[],
		{
			HOME: join(work, "user"),
			PRISMALENS_HOME: linkHome,
			PRISMALENS_INSTALL_DIR: installDir,
			PRISMALENS_INSTALL_BIN_DIR: join(work, "bin"),
		},
		tools,
	);
	assert.equal(r.status, 1, r.stderr);
	assert.ok(
		r.stderr.includes(
			`  ✘ ${JSON.parse(readFileSync(HOME_ROOTS_JSON, "utf8"))
				.installerMessages.overlap.replace("{home}", () => linkHome)
				.replace("{install}", () => installDir)}`,
		),
		r.stderr,
	);
	assert.equal(existsSync(curlLog), false);
	assert.equal(existsSync(`${installDir}.lock`), false);
});

for (const shape of ["R1", "equal", "H-in-I", "I-in-H"]) {
	for (const [action, args] of [
		["install", []],
		["uninstall", ["--uninstall"]],
	]) {
		test(`install.sh ${action} refuses ${shape} while preserving 0.5.x home bytes`, {
			skip: shSkip || legacyHomeSkip,
		}, () => {
			const work = mkdtempSync(join(scratch, `preserve-${shape}-`));
			const mirror = join(work, "mirror");
			const curlLog = join(work, "curl.log");
			const tools = makeTools(work, mirror, curlLog);
			const caseRoot = toShPath(work);
			const installDir = `${caseRoot}/install`;
			const hInI = `${installDir}/sub`;
			const parentH = `${caseRoot}/parent-home`;
			const iInParent = `${parentH}/install`;

			const configs = {
				R1: {
					extra: { PRISMALENS_WORKSPACE_DIR: `${caseRoot}/old` },
					instPath: installDir,
					checkPath: hInI,
				},
				equal: {
					extra: { PRISMALENS_HOME: installDir },
					instPath: installDir,
					checkPath: hInI,
				},
				"H-in-I": {
					extra: { PRISMALENS_HOME: hInI },
					instPath: installDir,
					checkPath: hInI,
				},
				"I-in-H": {
					extra: { PRISMALENS_HOME: parentH },
					instPath: iInParent,
					checkPath: parentH,
				},
			};
			const cfg = configs[shape];
			mkdirSync(fromShPath(cfg.instPath), { recursive: true });
			mkdirSync(fromShPath(cfg.checkPath), { recursive: true });
			copyLegacyHome(fromShPath(cfg.checkPath));
			const before = inventory(fromShPath(cfg.checkPath));

			const r = runInstaller(
				args,
				{
					HOME: `${caseRoot}/user`,
					PRISMALENS_INSTALL_DIR: cfg.instPath,
					PRISMALENS_INSTALL_BIN_DIR: `${caseRoot}/bin`,
					...cfg.extra,
				},
				tools,
			);
			assert.equal(r.status, 1, r.stderr);
			assert.deepEqual(inventory(fromShPath(cfg.checkPath)), before);
			assert.equal(existsSync(curlLog), false);
			assert.equal(existsSync(`${fromShPath(cfg.instPath)}.lock`), false);
		});
	}
}

// An installed copy laid out by hand. Its pl accepts only `reset --yes`, needs the receipt and
// wrapper still in place, and removes only the fixture home.
function installedFixture({ os = "linux", defaults = false } = {}) {
	const work = mkdtempSync(join(scratch, "purge-"));
	const tools = makeTools(work, join(work, "mirror"), join(work, "curl.log"));
	if (os === "darwin") {
		writeFileSync(
			join(tools, "uname"),
			'#!/bin/sh\nif [ "$1" = -m ]; then echo arm64; else echo Darwin; fi\n',
		);
	}
	const at = (...parts) => join(work, ...parts);
	const sh = (...parts) => toShPath(at(...parts));
	const userHome = ["user"];
	const home = defaults ? ["user", ".prismalens"] : ["custom-home"];
	const config =
		os === "darwin"
			? ["user", "Library", "Application Support"]
			: defaults
				? ["user", ".config"]
				: ["xdg-config"];
	const cacheRoot =
		os === "darwin"
			? ["user", "Library", "Caches"]
			: defaults
				? ["user", ".cache"]
				: ["xdg-cache"];
	const dirs = {
		H: home,
		E: [...config, "PrismaLens"],
		cache: [...cacheRoot, "@prismalensdesktop-updater"],
	};
	const neighbors = [
		[...home.slice(0, -1), `${home.at(-1)}-neighbor`, "keep"],
		[...config, "PrismaLens-neighbor", "keep"],
		[...cacheRoot, "@prismalensdesktop-updater-neighbor", "keep"],
		[...cacheRoot, "prismalens-updater", "keep"],
		[...config, "keep"],
		[...cacheRoot, "keep"],
	];
	// On macOS the XDG variables name no app folder, so what sits under them stays.
	if (os === "darwin") {
		neighbors.push(
			["xdg-config", "PrismaLens", "keep"],
			["xdg-cache", "@prismalensdesktop-updater", "keep"],
		);
	}
	const put = (parts, text) => {
		mkdirSync(at(...parts.slice(0, -1)), { recursive: true });
		writeFileSync(at(...parts), text);
	};
	for (const dir of Object.values(dirs)) put([...dir, "data"], "mine\n");
	for (const file of neighbors) put(file, "theirs\n");

	const marker = "# Added by the PrismaLens installer";
	const runtimePl = ["install", "runtime", "0.6.0", "bin", "pl"];
	const receipt = ["install", "receipt"];
	const wrapper = ["bin", "pl"];
	const rc = ["user", ".profile"];
	const rcText = `# mine\n${marker}\nexport PATH="${sh("bin")}:$PATH"\n`;
	put(
		runtimePl,
		`#!/bin/sh
printf '%s\\n' "$*" >>'${sh("calls.log")}'
[ "$#" -eq 2 ] && [ "$1" = reset ] && [ "$2" = --yes ] || exit 9
[ -x '${sh(...runtimePl)}' ] && [ -f '${sh(...receipt)}' ] && [ -f '${sh(...wrapper)}' ] || exit 8
target=\${PRISMALENS_HOME:-$HOME/.prismalens}
[ "$target" = '${sh(...home)}' ] || exit 7
[ "\${STUB_REFUSE:-}" != 1 ] || { echo 'reset refused' >&2; exit 1; }
rm -rf "$target"
`,
	);
	put(wrapper, `#!/bin/sh\n${marker}\nexec '${sh(...runtimePl)}' "$@"\n`);
	put(
		["bin", "prismalens"],
		`#!/bin/sh\n${marker}\nexec '${sh(...runtimePl)}' "$@"\n`,
	);
	for (const file of [runtimePl, wrapper]) chmodSync(at(...file), 0o755);
	put(rc, rcText);
	put(
		receipt,
		`version=0.6.0\nchannel=installer\ntarget=${os}-x64\nbin_dir=${sh("bin")}\nrc=${sh(...rc)}\ndesktop=0\ndesktop_app=\ndesktop_app_id=\n`,
	);

	const env = {
		HOME: sh(...userHome),
		PRISMALENS_INSTALL_DIR: sh("install"),
		PRISMALENS_INSTALL_BIN_DIR: sh("bin"),
		...(defaults ? {} : { PRISMALENS_HOME: sh(...home) }),
		...(os === "darwin" || !defaults
			? { XDG_CONFIG_HOME: sh("xdg-config"), XDG_CACHE_HOME: sh("xdg-cache") }
			: {}),
	};
	const installed = [runtimePl, receipt, wrapper, ["bin", "prismalens"], rc];
	return {
		// Git for Windows' sh puts its own uname first, so the fake one is prepended inside the shell.
		run: (args, extra = {}) =>
			spawnSync(
				SH,
				[
					"-c",
					'PATH="$0:$PATH"; exec sh "$@"',
					toShPath(tools),
					toShPath(INSTALLER),
					...args,
				],
				{
					env: {
						PATH: "/usr/bin:/bin",
						NO_COLOR: "1",
						CI: "1",
						...env,
						...extra,
					},
					encoding: "utf8",
					timeout: 30_000,
					windowsHide: true,
				},
			),
		paths: Object.values(dirs).map((dir) => sh(...dir)),
		home: sh(...home),
		present: () =>
			Object.fromEntries(
				Object.entries(dirs).map(([k, dir]) => [k, existsSync(at(...dir))]),
			),
		data: () =>
			Object.values(dirs).map((dir) =>
				readFileSync(at(...dir, "data"), "utf8"),
			),
		neighbors: () => neighbors.map((f) => readFileSync(at(...f), "utf8")),
		theirs: neighbors.map(() => "theirs\n"),
		installed: () => installed.map((f) => readFileSync(at(...f), "utf8")),
		uninstalled: () => ({
			install: existsSync(at("install")),
			pl: existsSync(at(...wrapper)),
			prismalens: existsSync(at("bin", "prismalens")),
			rc: readFileSync(at(...rc), "utf8"),
		}),
		calls: () =>
			existsSync(at("calls.log"))
				? readFileSync(at("calls.log"), "utf8").trim().split("\n")
				: [],
	};
}

const GONE = { install: false, pl: false, prismalens: false, rc: "# mine\n" };

test("install.sh --uninstall without --purge removes the install, runs no reset and keeps H, E and the updater cache", {
	skip: shSkip,
}, () => {
	const f = installedFixture();
	const r = f.run(["--uninstall"]);
	assert.equal(r.status, 0, r.stderr);
	assert.deepEqual(f.uninstalled(), GONE);
	assert.deepEqual(f.calls(), []);
	assert.deepEqual(f.data(), ["mine\n", "mine\n", "mine\n"]);
	assert.deepEqual(f.neighbors(), f.theirs);
	assert.ok(
		r.stderr.includes(`Your PrismaLens home is kept: ${f.home}`),
		r.stderr,
	);
});

for (const [name, options] of [
	["Linux with PRISMALENS_HOME and XDG folders set", {}],
	["Linux default folders", { defaults: true }],
	["macOS", { os: "darwin", defaults: true }],
]) {
	test(`install.sh --uninstall --purge on ${name} resets through the installed pl, then prints and removes H, E and the updater cache, leaving neighbors`, {
		skip: shSkip,
	}, () => {
		const f = installedFixture(options);
		const r = f.run(["--uninstall", "--purge"]);
		assert.equal(r.status, 0, r.stderr);
		assert.deepEqual(f.calls(), ["reset --yes"]);
		assert.deepEqual(f.present(), { H: false, E: false, cache: false });
		assert.deepEqual(f.uninstalled(), GONE);
		assert.deepEqual(f.neighbors(), f.theirs);
		const output = r.stdout + r.stderr;
		assert.deepEqual(
			r.stderr.split(/\r?\n/).filter((line) => line.includes("Purging:")),
			f.paths.map((path) => `  Purging: ${path}`),
		);
		assert.equal(output.includes("home is kept"), false, output);
	});
}

test("install.sh --purge without --uninstall is refused, saying it needs --uninstall, and changes nothing", {
	skip: shSkip,
}, () => {
	const f = installedFixture();
	const before = f.installed();
	const r = f.run(["--purge"]);
	assert.notEqual(r.status, 0, r.stderr);
	assert.match(r.stderr, /--purge.*--uninstall|--uninstall.*--purge/);
	assert.deepEqual(f.calls(), []);
	assert.deepEqual(f.installed(), before);
	assert.deepEqual(f.data(), ["mine\n", "mine\n", "mine\n"]);
});

test("install.sh --uninstall --purge stops when pl reset refuses: the install, H, E and the updater cache all stay", {
	skip: shSkip,
}, () => {
	const f = installedFixture();
	const before = f.installed();
	const r = f.run(["--uninstall", "--purge"], { STUB_REFUSE: "1" });
	assert.notEqual(r.status, 0, r.stderr);
	assert.deepEqual(f.calls(), ["reset --yes"]);
	assert.deepEqual(f.installed(), before);
	assert.deepEqual(f.data(), ["mine\n", "mine\n", "mine\n"]);
	assert.deepEqual(f.neighbors(), f.theirs);
});
