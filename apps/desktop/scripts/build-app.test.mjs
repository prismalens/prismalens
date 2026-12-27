// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// The native packaging (#1239 (a)): the stamp each artifact carries, the version keys each OS reads,
// the NSIS uninstaller's file list, the deb's maintainer and its maintainer scripts, the
// electron-builder settings the spec pins, and the update feed's signatures (#1487).
import { spawnSync } from "node:child_process";
import { generateKeyPairSync, sign } from "node:crypto";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
	canonicalizeForSigning,
	computeUpdateManifestKeyId,
	verifyManifestSignatures,
} from "builder-util-runtime";
import { describe, expect, it } from "vitest";
import { parse, stringify } from "yaml";
import { desktopNames, payload } from "../../../scripts/release-artifacts.mjs";
import { readAppStamp } from "../src/launcher.ts";
import {
	BUILD_FALLBACK_MAINTAINER,
	builderEnv,
	DEB_MAINTAINER,
	debMaintainer,
	installedFilesNsh,
	NATIVE,
	nativeArgs,
	versionArgs,
	writeStamp,
} from "./build-app.mjs";
import { signFeed } from "./update-signing.mjs";

const pkgDir = fileURLToPath(new URL("..", import.meta.url));
const pkg = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8"));
const text = (...path) => readFileSync(join(pkgDir, ...path), "utf8");
const posix = (p) => p.replaceAll("\\", "/");

describe("writeStamp", () => {
	it.each(["zip", "nsis", "dmg", "deb"])(
		'writes exactly {"kind":"%s"} into app-owner.json, which readAppStamp reads back',
		(kind) => {
			const dir = mkdtempSync(join(tmpdir(), "stamp-"));
			writeStamp(kind, dir);
			expect(readFileSync(join(dir, "app-owner.json"), "utf8")).toBe(
				`{"kind":"${kind}"}`,
			);
			expect(readAppStamp(dir)).toBe(kind);
		},
	);

	it("replaces the previous stamp, so the second run of an OS's two builds carries its own kind", () => {
		const dir = mkdtempSync(join(tmpdir(), "stamp-"));
		writeStamp("zip", dir);
		writeStamp("nsis", dir);
		expect(readFileSync(join(dir, "app-owner.json"), "utf8")).toBe(
			'{"kind":"nsis"}',
		);
	});

	it("is packed through extraResources as resources/app-owner.json", () => {
		expect(pkg.build.extraResources).toContainEqual({
			from: "build/app-owner.json",
			to: "app-owner.json",
		});
	});
});

describe("the native target of each OS", () => {
	it("is nsis for win32, dmg for darwin and deb for linux, each producing the extension its matrix row names", () => {
		expect(
			Object.fromEntries(
				Object.entries(NATIVE).map(([os, n]) => [
					os,
					[n.kind, n.ext, n.target],
				]),
			),
		).toEqual({
			win32: ["nsis", ".exe", ["--win", "nsis"]],
			darwin: ["dmg", ".dmg", ["--mac", "dmg"]],
			linux: ["deb", ".deb", ["--linux", "deb"]],
		});
		const rows = payload("0.5.8", "release").filter(
			(p) => p.row.kind === "installer" && p.row.primary,
		);
		expect(
			rows.map((p) => [p.row.os, p.name.endsWith(NATIVE[p.row.os].ext)]),
		).toEqual([
			["win32", true],
			["darwin", true],
			["linux", true],
		]);
	});
});

describe("versionArgs", () => {
	it("passes macOS the x.y.z of a stable release for both bundle versions", () => {
		expect(versionArgs("0.5.8", "darwin")).toEqual([
			"-c.mac.bundleShortVersion=0.5.8",
			"-c.mac.bundleVersion=0.5.8",
		]);
	});

	it("passes macOS only the x.y.z of a nightly, never its prerelease string", () => {
		expect(versionArgs("0.5.8-nightly.20261202.3", "darwin")).toEqual([
			"-c.mac.bundleShortVersion=0.5.8",
			"-c.mac.bundleVersion=0.5.8",
		]);
	});

	it("passes Windows the whole semver as buildVersion, a nightly's prerelease included, and no build number", () => {
		expect(versionArgs("0.5.8", "win32")).toEqual(["-c.buildVersion=0.5.8"]);
		expect(versionArgs("0.5.8-nightly.20261202.3", "win32")).toEqual([
			"-c.buildVersion=0.5.8-nightly.20261202.3",
		]);
		expect(JSON.stringify(pkg.build)).not.toMatch(/buildNumber/);
	});

	it("passes Linux nothing, so the deb's Version comes from package.json", () => {
		expect(versionArgs("0.5.8-nightly.20261202.3", "linux")).toEqual([]);
		expect(versionArgs("0.5.8", "freebsd")).toEqual([]);
	});
});

// The deb's default name starts with the scoped package name, whose "/" fpm reads as a folder.
describe("nativeArgs", () => {
	const nightly = "0.5.8-nightly.20261202.4";
	const cases = [
		{
			os: "linux",
			version: "0.5.7",
			channel: "release",
			name: "prismalens-app_0.5.7_amd64-unsigned.deb",
			args: [
				"--linux",
				"deb",
				"-c.deb.artifactName=prismalens-app_0.5.7_amd64-unsigned.deb",
				`-c.linux.maintainer=${debMaintainer()}`,
			],
		},
		{
			os: "darwin",
			version: "0.5.7",
			channel: "release",
			name: "PrismaLens-0.5.7-mac-arm64-unsigned.dmg",
			args: [
				"--mac",
				"dmg",
				"-c.mac.bundleShortVersion=0.5.7",
				"-c.mac.bundleVersion=0.5.7",
				"-c.dmg.artifactName=PrismaLens-0.5.7-mac-arm64-unsigned.dmg",
			],
		},
		{
			os: "win32",
			version: "0.5.7",
			channel: "release",
			name: "PrismaLens-Setup-0.5.7-win-x64-unsigned.exe",
			args: [
				"--win",
				"nsis",
				"-c.buildVersion=0.5.7",
				"-c.nsis.artifactName=PrismaLens-Setup-0.5.7-win-x64-unsigned.exe",
			],
		},
		{
			os: "linux",
			version: nightly,
			channel: "nightly",
			name: "prismalens-app_0.5.8-nightly.20261202.4_amd64-unsigned.deb",
			args: [
				"--linux",
				"deb",
				"-c.deb.artifactName=prismalens-app_0.5.8-nightly.20261202.4_amd64-unsigned.deb",
				`-c.linux.maintainer=${debMaintainer()}`,
			],
		},
		{
			os: "darwin",
			version: nightly,
			channel: "nightly",
			name: "PrismaLens-0.5.8-nightly.20261202.4-mac-arm64-unsigned.dmg",
			args: [
				"--mac",
				"dmg",
				"-c.mac.bundleShortVersion=0.5.8",
				"-c.mac.bundleVersion=0.5.8",
				"-c.dmg.artifactName=PrismaLens-0.5.8-nightly.20261202.4-mac-arm64-unsigned.dmg",
			],
		},
		{
			os: "win32",
			version: nightly,
			channel: "nightly",
			name: "PrismaLens-Setup-0.5.8-nightly.20261202.4-win-x64-unsigned.exe",
			args: [
				"--win",
				"nsis",
				"-c.buildVersion=0.5.8-nightly.20261202.4",
				"-c.nsis.artifactName=PrismaLens-Setup-0.5.8-nightly.20261202.4-win-x64-unsigned.exe",
			],
		},
	];

	it.each(cases)(
		"writes the $os $channel installer under its matrix row's name, $name, with no / or @",
		({ os, version, channel, name, args }) => {
			const rows = payload(version, channel).filter(
				(p) =>
					p.row.os === os &&
					p.row.kind === "installer" &&
					`.${p.row.format}` === NATIVE[os].ext,
			);
			expect(rows.map((p) => p.name)).toEqual([name]);
			expect(desktopNames(version, channel, os)).toContain(name);
			expect(name).not.toMatch(/[/@]/);
			expect(nativeArgs(os, version, channel)).toEqual({
				spec: NATIVE[os],
				name,
				args,
			});
		},
	);

	it("throws on an OS with no native installer", () => {
		expect(() => nativeArgs("freebsd", "0.5.7", "release")).toThrow(
			new Error("no native installer on freebsd"),
		);
	});
});

describe("installedFilesNsh", () => {
	const tree = () => {
		const dir = mkdtempSync(join(tmpdir(), "app-"));
		for (const d of ["resources/locales", "resources/empty", "swiftshader"])
			mkdirSync(join(dir, d), { recursive: true });
		for (const f of [
			"PrismaLens.exe",
			"resources/app.asar",
			"resources/locales/en-US.pak",
			"swiftshader/vk.dll",
		])
			writeFileSync(join(dir, f), "x");
		return dir;
	};
	const lines = (dir) => installedFilesNsh(dir).split("\r\n");

	it("deletes each shipped file, then the uninstaller and its icon, then removes each folder deepest first, then the install folder", () => {
		const out = lines(tree());
		const files = out.slice(0, 4);
		expect([...files].sort()).toEqual(
			[
				'Delete "$INSTDIR\\PrismaLens.exe"',
				'Delete "$INSTDIR\\resources\\app.asar"',
				'Delete "$INSTDIR\\resources\\locales\\en-US.pak"',
				'Delete "$INSTDIR\\swiftshader\\vk.dll"',
			].sort(),
		);
		expect(out.slice(4, 6)).toEqual([
			// biome-ignore lint/suspicious/noTemplateCurlyInString: an NSIS define, not a JS placeholder
			'Delete "$INSTDIR\\${UNINSTALL_FILENAME}"',
			'Delete "$INSTDIR\\uninstallerIcon.ico"',
		]);
		const dirs = out.slice(6, -2);
		const depth = (d) => d.split("\\").length;
		// The two folders two levels down come first, in either order, then the two at the top.
		expect(dirs.map(depth)).toEqual([3, 3, 2, 2]);
		expect(dirs.slice(0, 2).sort()).toEqual(
			[
				'RMDir "$INSTDIR\\resources\\empty"',
				'RMDir "$INSTDIR\\resources\\locales"',
			].sort(),
		);
		expect(dirs.slice(2).sort()).toEqual(
			['RMDir "$INSTDIR\\resources"', 'RMDir "$INSTDIR\\swiftshader"'].sort(),
		);
		expect(out.slice(-2)).toEqual(['RMDir "$INSTDIR"', ""]);
	});

	it("puts a deeper folder before its parent, so the parent is empty when it is removed", () => {
		const dirs = lines(tree()).filter((l) => l.startsWith("RMDir"));
		expect(dirs.indexOf('RMDir "$INSTDIR\\resources\\locales"')).toBeLessThan(
			dirs.indexOf('RMDir "$INSTDIR\\resources"'),
		);
		expect(dirs.indexOf('RMDir "$INSTDIR\\resources\\empty"')).toBeLessThan(
			dirs.indexOf('RMDir "$INSTDIR\\resources"'),
		);
		expect(dirs.at(-1)).toBe('RMDir "$INSTDIR"');
	});

	it("never removes a folder recursively, so a file a user added later is not touched", () => {
		const out = installedFilesNsh(tree());
		expect(out).not.toMatch(/RMDir \/r/i);
		expect(out).not.toMatch(/RMDir "\$INSTDIR\\\\?\*/);
		expect(lines(tree()).filter((l) => l.startsWith("Delete")).length).toBe(6);
	});

	it("ends every line with CRLF, the last one too", () => {
		const out = installedFilesNsh(tree());
		expect(out.endsWith('RMDir "$INSTDIR"\r\n')).toBe(true);
		expect(/(?<!\r)\n/.test(out)).toBe(false);
	});

	it("lists only the uninstaller's two files and the install folder for an empty app", () => {
		const dir = mkdtempSync(join(tmpdir(), "app-"));
		expect(lines(dir)).toEqual([
			// biome-ignore lint/suspicious/noTemplateCurlyInString: an NSIS define, not a JS placeholder
			'Delete "$INSTDIR\\${UNINSTALL_FILENAME}"',
			'Delete "$INSTDIR\\uninstallerIcon.ico"',
			'RMDir "$INSTDIR"',
			"",
		]);
	});

	it("escapes a $ in a file name as $$ so NSIS does not read a variable", () => {
		const dir = mkdtempSync(join(tmpdir(), "app-"));
		writeFileSync(join(dir, "a$INSTDIR.txt"), "x");
		expect(lines(dir)[0]).toBe('Delete "$INSTDIR\\a$$INSTDIR.txt"');
	});

	it.skipIf(process.platform === "win32")(
		"escapes a double quote in a file name as $\\\" (a file name can't hold one on Windows)",
		() => {
			const dir = mkdtempSync(join(tmpdir(), "app-"));
			writeFileSync(join(dir, 'say "hi".txt'), "x");
			expect(lines(dir)[0]).toBe('Delete "$INSTDIR\\say $\\"hi$\\".txt"');
		},
	);
});

describe("the deb's maintainer", () => {
	it("falls back to the build's own address while no role address is set, and is always a valid Maintainer field", () => {
		expect(BUILD_FALLBACK_MAINTAINER).toBe("PrismaLens <noreply@github.com>");
		expect(debMaintainer()).toBe(
			DEB_MAINTAINER === ""
				? "PrismaLens <noreply@github.com>"
				: DEB_MAINTAINER,
		);
		expect(debMaintainer()).toMatch(/^[^<>]+ <[^<>@\s]+@[^<>\s]+>$/);
	});

	it("is one constant, so the build passes -c.linux.maintainer from nowhere else", () => {
		const source = text("scripts", "build-app.mjs");
		expect(source.match(/-c\.linux\.maintainer=/g)).toHaveLength(1);
		expect(source).toContain("-c.linux.maintainer=${debMaintainer()}");
		expect(pkg.build.linux.maintainer).toBeUndefined();
		expect(pkg.author.email).toBeUndefined();
	});
});

describe("the electron-builder settings the spec pins", () => {
	it("builds a per-user one-click NSIS installer with its own Start menu folder, no Desktop shortcut and user data kept", () => {
		expect(pkg.build.nsis).toEqual({
			oneClick: true,
			perMachine: false,
			createStartMenuShortcut: true,
			menuCategory: "PrismaLens",
			shortcutName: "PrismaLens",
			createDesktopShortcut: false,
			deleteAppDataOnUninstall: false,
			include: "build/installer.nsh",
		});
		expect(pkg.build.appId).toBe("io.prismalens.desktop");
	});

	it("ad-hoc signs the macOS bundle without the hardened runtime and leaves the dmg image unsigned", () => {
		expect([
			pkg.build.mac.identity,
			pkg.build.mac.hardenedRuntime,
			pkg.build.mac.sign,
			pkg.build.dmg,
		]).toEqual(["-", false, undefined, { sign: false }]);
	});

	it("packs exactly the listed files and extra resources, declared directly on build, mac and linux with no fileOptions", () => {
		expect(pkg.build.files).toEqual([
			"dist/**/*.js",
			"dist/**/*.cjs",
			"assets/**",
			"package.json",
			{
				from: "../runtime",
				to: "node_modules/prismalens",
				filter: [
					"package.json",
					"dist/src/host/config/**/*.{js,mjs}",
					"dist/src/host/auth/device-cookie.js",
				],
			},
		]);
		expect(pkg.build.extraResources).toEqual([
			{ from: "resources/prismalens.asar", to: "prismalens.asar" },
			{
				from: "resources/prismalens.asar.unpacked",
				to: "prismalens.asar.unpacked",
			},
			{ from: "build/app-owner.json", to: "app-owner.json" },
		]);
		expect(pkg.build.mac.extraResources).toEqual([
			{
				from: "node_modules/electron/dist/LICENSE",
				to: "LICENSE.electron.txt",
			},
			{
				from: "node_modules/electron/dist/LICENSES.chromium.html",
				to: "LICENSES.chromium.html",
			},
		]);
		expect(pkg.build.linux.extraResources).toEqual([
			{ from: "build/icon.png", to: "icon.png" },
		]);
		expect(pkg.build.win.extraResources).toBeUndefined();
		expect(JSON.stringify(pkg.build)).not.toMatch(/fileOptions/);
	});

	it("pins the stable electron-builder 26.18.1 and electron-updater 6.8.12, and installs that updater", () => {
		expect([
			pkg.devDependencies["electron-builder"],
			pkg.dependencies["electron-updater"],
		]).toEqual(["26.18.1", "6.8.12"]);
		const updater = join(
			pkgDir,
			"node_modules",
			"electron-updater",
			"package.json",
		);
		expect(JSON.parse(readFileSync(updater, "utf8")).version).toBe("6.8.12");
	});

	it("names the deb prismalens-app, with its own maintainer scripts and AppArmor profile, vendor PrismaLens", () => {
		expect([
			pkg.build.deb,
			pkg.build.linux.vendor,
			pkg.build.linux.executableName,
		]).toEqual([
			{
				packageName: "prismalens-app",
				afterInstall: "build/deb-after-install.sh",
				afterRemove: "build/deb-after-remove.sh",
				appArmorProfile: "build/apparmor-profile.tpl",
			},
			"PrismaLens",
			"prismalens",
		]);
	});

	it("publishes nothing: no updater feed, no publish block", () => {
		expect(pkg.build.publish).toBeUndefined();
		expect(JSON.stringify(pkg.build)).not.toMatch(/latest.*\.yml|blockmap/);
	});
});

describe("installer.nsh", () => {
	const nsh = text("build", "installer.nsh");
	const macro = (name) => {
		const m = new RegExp(`!macro ${name}\\n([\\s\\S]*?)!macroend`).exec(nsh);
		expect(m, `no macro ${name}`).not.toBeNull();
		return m[1];
	};

	it("refuses a destination that is not empty and not a previous install, with the spec's message and a non-zero exit", () => {
		const init = macro("customInit");
		expect(init).toContain(
			'ReadRegStr $0 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation',
		);
		expect(init).toContain("${If} $0 != $INSTDIR");
		expect(init).toContain(
			"PrismaLens can't install into $INSTDIR: it isn't empty and isn't a previous PrismaLens install.",
		);
		expect(init).toContain("SetErrorLevel 2");
	});

	it("removes only the listed files, never the install folder recursively", () => {
		const remove = macro("customRemoveFiles");
		expect(remove).toContain(
			'!include "${BUILD_RESOURCES_DIR}\\installed-files.nsh"',
		);
		expect(remove).not.toMatch(/RMDir\s+\/r/i);
	});

	it("removes the updater cache folder recursively on a full uninstall, never on an update, and nothing else recursively", () => {
		const recursive = (source) =>
			source
				.split("\n")
				.map((line) => line.trim())
				.filter((line) => /^RMDir\b.*\s\/r\b/i.test(line));
		const only = ['RMDir /r "$LOCALAPPDATA\\@prismalensdesktop-updater"'];
		const fullUninstall =
			/\$\{IfNot\} \$\{isUpdated\}\n([\s\S]*?)\$\{EndIf\}/.exec(
				macro("customUnInstall"),
			);
		expect(recursive(fullUninstall?.[1] ?? "")).toEqual(only);
		expect(recursive(nsh)).toEqual(only);
	});
});

// The name electron-updater caches under, derived by the pinned builder rather than guessed.
describe("the updater cache folder", () => {
	// Neither package exports its package.json, so it is read through the installed link.
	const builder = () =>
		realpathSync(
			join(pkgDir, "node_modules", "electron-builder", "package.json"),
		);
	const derived = async () => {
		const lib = createRequire(builder()).resolve("app-builder-lib");
		const { AppInfo } = await import(
			pathToFileURL(join(dirname(lib), "appInfo.js")).href
		);
		return new AppInfo({ metadata: pkg, config: pkg.build }, undefined)
			.updaterCacheDirName;
	};

	it("is @prismalensdesktop-updater, as the pinned electron-builder derives it from package.json", async () => {
		expect(JSON.parse(readFileSync(builder(), "utf8")).version).toBe(
			pkg.devDependencies["electron-builder"],
		);
		expect(await derived()).toBe("@prismalensdesktop-updater");
	});

	it.each(["install.sh", "install.ps1"])(
		"is the only updater cache %s names",
		async (script) => {
			const source = text("..", "..", "scripts", "install", script);
			const named = source.match(/@?[\w-]*prismalens[\w-]*-updater\b/gi) ?? [];
			expect([...new Set(named)]).toEqual([await derived()]);
		},
	);
});

describe("the deb's maintainer scripts", () => {
	const after = {
		install: text("build", "deb-after-install.sh"),
		remove: text("build", "deb-after-remove.sh"),
	};

	it("link no /usr/bin/prismalens and register no alternative, since that name is the CLI's", () => {
		for (const script of Object.values(after)) {
			const code = script
				.split("\n")
				.filter((line) => !line.trim().startsWith("#"))
				.join("\n");
			expect(code).not.toMatch(/\/usr\/bin\/prismalens|update-alternatives/);
		}
	});

	it("use the prismalens-app profile and never the script installer's /etc/apparmor.d/prismalens", () => {
		for (const script of Object.values(after)) {
			expect(script).not.toMatch(/\/etc\/apparmor\.d\/prismalens(?!-app)/);
			expect(script).toContain("/etc/apparmor.d/prismalens-app");
		}
		const profile = text("build", "apparmor-profile.tpl");
		expect(profile).toContain(
			'profile prismalens-app "/opt/${sanitizedProductName}/${executable}"',
		);
		expect(profile).not.toMatch(/profile prismalens\s/);
	});

	/** Runs after-remove for `action` with the profile at a scratch path, and apparmor_parser logging its calls. */
	const remove = (action) => {
		const dir = mkdtempSync(join(tmpdir(), "deb-"));
		const bin = join(dir, "bin");
		mkdirSync(bin);
		const log = join(dir, "calls.log");
		writeFileSync(log, "");
		for (const cmd of ["apparmor_status", "apparmor_parser"]) {
			writeFileSync(
				join(bin, cmd),
				`#!/usr/bin/env bash\necho "${cmd} $*" >> "${posix(log)}"\n`,
			);
			chmodSync(join(bin, cmd), 0o755);
		}
		const profile = posix(join(dir, "prismalens-app"));
		writeFileSync(profile, "profile");
		const script = after.remove.replaceAll(
			"/etc/apparmor.d/prismalens-app",
			profile,
		);
		const r = spawnSync("bash", ["-c", script, "after-remove", action], {
			encoding: "utf8",
			env: { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}` },
		});
		return {
			status: r.status,
			stderr: r.stderr,
			kept: existsSync(profile),
			calls: readFileSync(log, "utf8").split("\n").filter(Boolean),
			profile,
		};
	};

	it.each([
		"upgrade",
		"failed-upgrade",
		"abort-install",
		"abort-upgrade",
		"abort-remove",
		"",
	])("leaves the loaded profile and its file alone on %j", (action) => {
		const r = remove(action);
		expect([r.status, r.kept, r.calls]).toEqual([0, true, []]);
	});

	it.each(["remove", "purge"])(
		"unloads the profile and deletes its file on %s",
		(action) => {
			const r = remove(action);
			expect(r.status, r.stderr).toBe(0);
			expect([r.kept, r.calls]).toEqual([
				false,
				["apparmor_status --enabled", `apparmor_parser --remove ${r.profile}`],
			]);
		},
	);
});

describe("builderEnv", () => {
	const rootPm = JSON.parse(
		readFileSync(join(pkgDir, "../../package.json"), "utf8"),
	).packageManager;
	const agent = `${rootPm.replace("@", "/")} node/${process.version}`;

	it("reads a pnpm packageManager from the repo root", () => {
		expect(rootPm.startsWith("pnpm@")).toBe(true);
	});

	it("names the root pnpm as the user agent when the caller has no npm_config_user_agent or npm_execpath", () => {
		const env = builderEnv({ PATH: "/usr/bin" });
		expect(env).toEqual({ PATH: "/usr/bin", npm_config_user_agent: agent });
	});

	it("replaces npm's user agent with the root pnpm's and keeps npm_execpath", () => {
		const execpath = "/usr/lib/node_modules/npm/bin/npm-cli.js";
		const env = builderEnv({
			PATH: "/usr/bin",
			npm_config_user_agent: "npm/10.9.0 node/v22 linux x64",
			npm_execpath: execpath,
		});
		expect(env).toEqual({
			PATH: "/usr/bin",
			npm_config_user_agent: agent,
			npm_execpath: execpath,
		});
	});

	it("drops the build-number variables and keeps everything else", () => {
		const env = builderEnv({
			BUILD_NUMBER: "7",
			BUILD_BUILDNUMBER: "8",
			CI_PIPELINE_IID: "9",
			KEEP_ME: "yes",
		});
		expect(env).toEqual({ KEEP_ME: "yes", npm_config_user_agent: agent });
	});

	it("does not mutate the caller's env", () => {
		const caller = {
			BUILD_NUMBER: "7",
			npm_config_user_agent: "npm/10.9.0 node/v22 linux x64",
		};
		builderEnv(caller);
		expect(caller).toEqual({
			BUILD_NUMBER: "7",
			npm_config_user_agent: "npm/10.9.0 node/v22 linux x64",
		});
	});
});

describe("signFeed", () => {
	const feed = {
		version: "0.6.0",
		files: [{ url: "PrismaLens-Setup.exe", sha512: "c2hhNTEy", size: 123 }],
		path: "PrismaLens-Setup.exe",
		sha512: "c2hhNTEy",
		releaseDate: "2026-12-14T00:00:00.000Z",
	};
	const signed = async (count) => {
		const pairs = Array.from({ length: count }, () =>
			generateKeyPairSync("ed25519"),
		);
		const out = await signFeed(
			stringify(feed),
			pairs.map((p) => p.privateKey),
		);
		return { pairs, info: parse(out) };
	};
	const expected = (key) =>
		sign(null, Buffer.from(canonicalizeForSigning(feed)), key).toString(
			"base64",
		);

	it("signs once per key, in key order, and keeps every other field of the feed", async () => {
		const { pairs, info } = await signed(2);
		const { signature, signatures, ...rest } = info;
		expect(rest).toEqual(feed);
		expect(signatures).toEqual(
			pairs.map((p) => ({
				keyId: computeUpdateManifestKeyId(p.publicKey),
				signature: expected(p.privateKey),
			})),
		);
		expect(signature).toBe(expected(pairs[0].privateKey));
	});

	it("is accepted by verifyManifestSignatures for a client trusting either key alone, and by none trusting another", async () => {
		const { pairs, info } = await signed(2);
		for (const { publicKey } of pairs)
			expect(verifyManifestSignatures(info, [publicKey])).toEqual({
				ok: true,
				keyId: computeUpdateManifestKeyId(publicKey),
			});
		const other = generateKeyPairSync("ed25519").publicKey;
		expect(verifyManifestSignatures(info, [other])).toEqual({ ok: false });
		const tampered = {
			...info,
			files: [{ ...info.files[0], sha512: "b3RoZXI=" }],
		};
		expect(verifyManifestSignatures(tampered, [pairs[0].publicKey])).toEqual({
			ok: false,
		});
	});

	it("leaves a single signature field that a verifier ignoring the signatures list accepts with the first key only", async () => {
		const { pairs, info } = await signed(2);
		const { signatures: _, ...legacy } = info;
		expect(verifyManifestSignatures(legacy, [pairs[0].publicKey])).toEqual({
			ok: true,
			keyId: computeUpdateManifestKeyId(pairs[0].publicKey),
		});
		expect(verifyManifestSignatures(legacy, [pairs[1].publicKey])).toEqual({
			ok: false,
		});
	});
});
