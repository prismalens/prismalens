// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// The release gate (#717, #1239 (a)): --cli checks the five archives the npm launcher pins, --full
// the whole attached set exactly, each file against its SHA256SUMS line.
import "./lib/test-temp.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
	channelOf,
	missing,
	missingFull,
	TARGETS,
	verifyDir,
	verifyDirFull,
} from "./release-complete.mjs";

const SCRIPT = fileURLToPath(
	new URL("./release-complete.mjs", import.meta.url),
);
const V = "0.5.8";
const NV = "0.5.8-nightly.20261202";

const RELEASE = {
	"cli-darwin-arm64": "prismalens-0.5.8-darwin-arm64.tar.gz",
	"cli-darwin-x64": "prismalens-0.5.8-darwin-x64.tar.gz",
	"cli-linux-arm64": "prismalens-0.5.8-linux-arm64.tar.gz",
	"cli-linux-x64": "prismalens-0.5.8-linux-x64.tar.gz",
	"cli-win32-x64": "prismalens-0.5.8-win32-x64.zip",
	"zip-win32-x64": "PrismaLens-Windows-X64-unsigned.zip",
	"zip-darwin-arm64": "PrismaLens-macOS-ARM64-unsigned.zip",
	"zip-linux-x64": "PrismaLens-Linux-X64-unsigned.zip",
	"nsis-win-x64": "PrismaLens-Setup-0.5.8-win-x64-unsigned.exe",
	"dmg-mac-arm64": "PrismaLens-0.5.8-mac-arm64-unsigned.dmg",
	"deb-linux-amd64": "prismalens-app_0.5.8_amd64-unsigned.deb",
	"appimage-linux-x64": "PrismaLens-Linux-x64.AppImage",
	"update-win32-release": "latest.yml",
	"update-linux-release": "latest-linux.yml",
	"update-darwin-release": "latest-mac.yml",
	"install-sh": "install.sh",
	"install-ps1": "install.ps1",
	sbom: "prismalens-0.5.8.cdx.json",
	manifest: "release-artifacts.json",
};
const NIGHTLY = {
	"cli-darwin-arm64": `prismalens-${NV}-darwin-arm64.tar.gz`,
	"cli-darwin-x64": `prismalens-${NV}-darwin-x64.tar.gz`,
	"cli-linux-arm64": `prismalens-${NV}-linux-arm64.tar.gz`,
	"cli-linux-x64": `prismalens-${NV}-linux-x64.tar.gz`,
	"cli-win32-x64": `prismalens-${NV}-win32-x64.zip`,
	"zip-win32-x64": "PrismaLens-Windows-X64-unsigned.zip",
	"zip-darwin-arm64": "PrismaLens-macOS-ARM64-unsigned.zip",
	"zip-linux-x64": "PrismaLens-Linux-X64-unsigned.zip",
	"nsis-win-x64": `PrismaLens-Setup-${NV}-win-x64-unsigned.exe`,
	"dmg-mac-arm64": `PrismaLens-${NV}-mac-arm64-unsigned.dmg`,
	"deb-linux-amd64": `prismalens-app_${NV}_amd64-unsigned.deb`,
	"appimage-linux-x64": "PrismaLens-Linux-x64.AppImage",
	"update-win32-nightly": "nightly.yml",
	"update-linux-nightly": "nightly-linux.yml",
	"update-darwin-nightly": "nightly-mac.yml",
	"install-sh": "install.sh",
	"install-ps1": "install.ps1",
	sbom: `prismalens-${NV}.cdx.json`,
	manifest: "release-artifacts.json",
};
const ARCHIVES = Object.entries(RELEASE)
	.filter(([id]) => id.startsWith("cli-"))
	.map(([, n]) => n);

const sha = (text) => createHash("sha256").update(text).digest("hex");
const sumsOf = (names) => `${names.map((n) => `${sha(n)}  ${n}`).join("\n")}\n`;

/** A folder holding `names` (each file's content is its name) and, unless null, a SHA256SUMS of `sums`. */
function folder(names, { sums = names, extra = {} } = {}) {
	const dir = mkdtempSync(join(tmpdir(), "pl-rc-"));
	for (const n of names) writeFileSync(join(dir, n), n);
	for (const [n, c] of Object.entries(extra)) writeFileSync(join(dir, n), c);
	if (sums) writeFileSync(join(dir, "SHA256SUMS"), sumsOf(sums));
	return dir;
}
const cli = (...args) => {
	const r = spawnSync(process.execPath, [SCRIPT, ...args], {
		encoding: "utf8",
	});
	return {
		status: r.status,
		stdout: r.stdout,
		stderr: r.stderr,
		errors: r.stderr.split("\n").filter((l) => l.startsWith("::error::")),
	};
};
const cleanup = (...dirs) => {
	for (const d of dirs) rmSync(d, { recursive: true, force: true });
};

test("TARGETS are the five CLI platforms the launcher runs, and a nightly is told from a stable release by its version", () => {
	assert.deepEqual(TARGETS, [
		"darwin-arm64",
		"darwin-x64",
		"linux-arm64",
		"linux-x64",
		"win32-x64",
	]);
	assert.deepEqual(
		[
			channelOf("0.5.8"),
			channelOf("0.5.8-nightly.20261202"),
			channelOf("0.5.8-nightly.20261202.3"),
		],
		["release", "nightly", "nightly"],
	);
});

test("--full passes on the exact release set and on the exact nightly set, and says how many files it matched", () => {
	const rel = folder(Object.values(RELEASE));
	const nig = folder(Object.values(NIGHTLY));
	try {
		const a = cli("--full", "--dir", rel, V);
		const b = cli("--full", "--dir", nig, NV);
		assert.deepEqual(
			[a.status, a.stdout, a.errors, b.status, b.stdout, b.errors],
			[
				0,
				`${rel}: the release set of 19 files and SHA256SUMS, exactly, each matching it\n`,
				[],
				0,
				`${nig}: the nightly set of 19 files and SHA256SUMS, exactly, each matching it\n`,
				[],
			],
		);
	} finally {
		cleanup(rel, nig);
	}
});

for (const [kind, id] of [
	["a CLI archive", "cli-linux-x64"],
	["an app zip", "zip-darwin-arm64"],
	["an installer", "nsis-win-x64"],
	["another OS's installer", "deb-linux-amd64"],
	["a script", "install-ps1"],
	["the SBOM", "sbom"],
	["the manifest", "manifest"],
]) {
	test(`deleting ${kind} fails --full --dir naming the row ${id}`, () => {
		const name = RELEASE[id];
		const dir = folder(
			Object.values(RELEASE).filter((n) => n !== name),
			{ sums: Object.values(RELEASE) },
		);
		try {
			const r = cli("--full", "--dir", dir, V);
			assert.deepEqual(
				[r.status, r.errors],
				[1, [`::error::${id}: ${name} is not attached`]],
			);
		} finally {
			cleanup(dir);
		}
	});

	test(`corrupting ${kind} fails --full --dir naming the row ${id}`, () => {
		const name = RELEASE[id];
		const dir = folder(Object.values(RELEASE));
		writeFileSync(join(dir, name), "corrupted");
		try {
			const r = cli("--full", "--dir", dir, V);
			assert.deepEqual(
				[r.status, r.errors],
				[1, [`::error::${id}: ${name} does not match SHA256SUMS`]],
			);
		} finally {
			cleanup(dir);
		}
	});
}

test("a missing SHA256SUMS fails --full --dir with one error saying so", () => {
	const dir = folder(Object.values(RELEASE), { sums: null });
	try {
		const r = cli("--full", "--dir", dir, V);
		assert.deepEqual(
			[r.status, r.errors],
			[1, ["::error::SHA256SUMS is not attached"]],
		);
	} finally {
		cleanup(dir);
	}
});

test("a SHA256SUMS without a payload file's line fails --full --dir naming that file's row, and a SHA256SUMS holding another file's hash for it names the row too", () => {
	const lacking = folder(Object.values(RELEASE), {
		sums: Object.values(RELEASE).filter((n) => n !== "install.sh"),
	});
	const wrong = folder(Object.values(RELEASE));
	const lines = Object.values(RELEASE).map((n) =>
		n === RELEASE.sbom ? `${sha("another body")}  ${n}` : `${sha(n)}  ${n}`,
	);
	writeFileSync(join(wrong, "SHA256SUMS"), `${lines.join("\n")}\n`);
	try {
		assert.deepEqual(
			[
				cli("--full", "--dir", lacking, V).errors,
				cli("--full", "--dir", wrong, V).errors,
			],
			[
				["::error::install-sh: install.sh is not in SHA256SUMS"],
				["::error::sbom: prismalens-0.5.8.cdx.json does not match SHA256SUMS"],
			],
		);
	} finally {
		cleanup(lacking, wrong);
	}
});

test("a stray file in the folder fails --full, as does a SHA256SUMS line for a file that is no payload row", () => {
	const stray = folder(Object.values(RELEASE), { extra: { "stray.bin": "x" } });
	const listed = folder(Object.values(RELEASE), {
		sums: [...Object.values(RELEASE), "ghost.bin"],
	});
	try {
		assert.deepEqual(
			[cli("--full", "--dir", stray, V), cli("--full", "--dir", listed, V)].map(
				(r) => [r.status, r.errors],
			),
			[
				[
					1,
					[
						"::error::stray.bin is attached but is no row of scripts/release-artifacts.mjs",
					],
				],
				[
					1,
					[
						"::error::SHA256SUMS lists ghost.bin, which is no release payload file",
					],
				],
			],
		);
	} finally {
		cleanup(stray, listed);
	}
});

test("the other channel's native installer fails --full as an extra attachment in both directions", () => {
	const nightly = folder([...Object.values(NIGHTLY), RELEASE["nsis-win-x64"]]);
	const release = folder([...Object.values(RELEASE), NIGHTLY["nsis-win-x64"]]);
	try {
		assert.deepEqual(
			[
				cli("--full", "--dir", nightly, NV).errors,
				cli("--full", "--dir", release, V).errors,
			],
			[
				[
					`::error::SHA256SUMS lists ${RELEASE["nsis-win-x64"]}, which is no nightly payload file`,
					`::error::${RELEASE["nsis-win-x64"]} is attached but not emitted for nightly ${NV}`,
				],
				[
					`::error::SHA256SUMS lists ${NIGHTLY["nsis-win-x64"]}, which is no release payload file`,
					`::error::${NIGHTLY["nsis-win-x64"]} is attached but not emitted for release ${V}`,
				],
			],
		);
	} finally {
		cleanup(nightly, release);
	}
});

test("--channel overrides the default nightly channel and requires the stable updater manifests", () => {
	const dir = folder(Object.values(NIGHTLY));
	const stableDir = folder(
		Object.values(RELEASE).map((name) => name.replace(V, NV)),
	);
	try {
		const asNightly = cli("--full", "--dir", dir, NV);
		const asRelease = cli(
			"--full",
			"--dir",
			stableDir,
			NV,
			"--channel",
			"release",
		);
		assert.deepEqual(
			[asNightly.status, asNightly.stdout, asRelease.status, asRelease.stdout],
			[
				0,
				`${dir}: the nightly set of 19 files and SHA256SUMS, exactly, each matching it\n`,
				0,
				`${stableDir}: the release set of 19 files and SHA256SUMS, exactly, each matching it\n`,
			],
		);
	} finally {
		cleanup(dir);
		cleanup(stableDir);
	}
});

test("--full refuses a nightly missing the Windows package's portable ZIP", () => {
	const dir = folder(
		Object.values(NIGHTLY).filter((name) => name !== NIGHTLY["zip-win32-x64"]),
	);
	try {
		const result = cli("--full", "--dir", dir, NV);
		assert.deepEqual(
			[result.status, result.errors],
			[
				1,
				[
					"::error::zip-win32-x64: PrismaLens-Windows-X64-unsigned.zip is not attached",
				],
			],
		);
	} finally {
		cleanup(dir);
	}
});

test("--cli passes on a folder holding only prismalens-* archives and SHA256SUMS, and so does no flag; --full fails the same folder naming every other row", () => {
	const dir = folder(ARCHIVES);
	try {
		const ok = cli("--cli", "--dir", dir, V);
		const bare = cli("--dir", dir, V);
		const full = cli("--full", "--dir", dir, V);
		assert.deepEqual(
			[ok.status, ok.stdout, ok.errors, bare.status, bare.stdout, full.status],
			[
				0,
				`${dir}: 5 archives, each matching SHA256SUMS\n`,
				[],
				0,
				`${dir}: 5 archives, each matching SHA256SUMS\n`,
				1,
			],
		);
		assert.deepEqual(
			full.errors.map((e) => /^::error::([^:]+):/.exec(e)[1]),
			[
				"zip-win32-x64",
				"zip-darwin-arm64",
				"zip-linux-x64",
				"nsis-win-x64",
				"dmg-mac-arm64",
				"deb-linux-amd64",
				"appimage-linux-x64",
				"update-win32-release",
				"update-linux-release",
				"update-darwin-release",
				"install-sh",
				"install-ps1",
				"sbom",
				"manifest",
			],
		);
	} finally {
		cleanup(dir);
	}
});

test("--cli names a missing or altered archive, ignores anything else in the folder, and fails when SHA256SUMS is not attached", () => {
	const missingOne = folder(
		ARCHIVES.filter((n) => n !== RELEASE["cli-win32-x64"]),
		{ sums: ARCHIVES },
	);
	const altered = folder(ARCHIVES, { extra: { "stray.bin": "x" } });
	writeFileSync(join(altered, RELEASE["cli-linux-arm64"]), "changed");
	const noSums = folder(ARCHIVES, { sums: null });
	try {
		assert.deepEqual(
			[
				cli("--cli", "--dir", missingOne, V).errors,
				cli("--cli", "--dir", altered, V).errors,
				cli("--cli", "--dir", noSums, V).errors,
			],
			[
				[`::error::${RELEASE["cli-win32-x64"]} is not attached`],
				[`::error::${RELEASE["cli-linux-arm64"]} does not match SHA256SUMS`],
				["::error::SHA256SUMS is not attached"],
			],
		);
	} finally {
		cleanup(missingOne, altered, noSums);
	}
});

test("verifyDir and verifyDirFull return the problems the CLI prints, and an empty list when complete", async () => {
	const dir = folder(Object.values(RELEASE));
	try {
		assert.deepEqual(
			[
				await verifyDir(dir, V),
				await verifyDirFull(dir, V),
				await verifyDirFull(dir, V, "release"),
			],
			[[], [], []],
		);
		rmSync(join(dir, "install.sh"));
		assert.deepEqual(await verifyDirFull(dir, V), [
			"install-sh: install.sh is not attached",
		]);
	} finally {
		cleanup(dir);
	}
});

const hashesOf = (names) => new Map(names.map((n) => [n, sha(n)]));
const sumsText = (names) => names.map((n) => `${sha(n)}  ${n}`).join("\n");

test("missingFull is empty for the exact set, and each problem names its row: mismatched, not attached, not in SHA256SUMS", () => {
	const names = Object.values(RELEASE);
	assert.deepEqual(
		missingFull(V, "release", new Set(names), hashesOf(names), sumsText(names)),
		[],
	);
	const hashes = hashesOf(names);
	hashes.set("install.sh", "0".repeat(64));
	assert.deepEqual(
		missingFull(
			V,
			"release",
			new Set(names.filter((n) => n !== RELEASE.sbom)),
			hashes,
			sumsText(names.filter((n) => n !== "release-artifacts.json")),
		),
		[
			"install-sh: install.sh does not match SHA256SUMS",
			"sbom: prismalens-0.5.8.cdx.json is not attached",
			"manifest: release-artifacts.json is not in SHA256SUMS",
		],
	);
});

test("missing (the CLI projection) reports SHA256SUMS absent as one problem and each archive's state otherwise", () => {
	const hashes = hashesOf(ARCHIVES);
	assert.deepEqual(missing(V, hashes, null), ["SHA256SUMS is not attached"]);
	assert.deepEqual(missing(V, hashes, sumsText(ARCHIVES)), []);
	hashes.delete(RELEASE["cli-darwin-x64"]);
	assert.deepEqual(missing(V, hashes, sumsText(ARCHIVES)), [
		`${RELEASE["cli-darwin-x64"]} is not attached`,
	]);
});

// --public reads `<base>/<tag>/<file>` anonymously; file: URLs stand in for a GitHub release.
function published(tag, names, { sums = names } = {}) {
	const dir = mkdtempSync(join(tmpdir(), "pl-rc-"));
	mkdirSync(join(dir, tag));
	for (const n of names) writeFileSync(join(dir, tag, n), n);
	if (sums) writeFileSync(join(dir, tag, "SHA256SUMS"), sumsOf(sums));
	return dir;
}
const base = (dir) => pathToFileURL(dir).href;

test("--full --public passes on a published release and names the row of a file the public cannot read", () => {
	const ok = published("v0.5.8", Object.values(RELEASE));
	const lacking = published(
		"v0.5.8",
		Object.values(RELEASE).filter((n) => n !== RELEASE["dmg-mac-arm64"]),
		{ sums: Object.values(RELEASE) },
	);
	try {
		const good = cli("--full", "--public", "v0.5.8", V, "--base", base(ok));
		const bad = cli("--full", "--public", "v0.5.8", V, "--base", base(lacking));
		assert.deepEqual(
			[good.status, good.errors, bad.status, bad.errors],
			[
				0,
				[],
				1,
				[`::error::dmg-mac-arm64: ${RELEASE["dmg-mac-arm64"]} is not attached`],
			],
		);
	} finally {
		cleanup(ok, lacking);
	}
});

test("--full --public with no readable SHA256SUMS fails saying so, and --cli --public passes on the five archives alone", () => {
	const noSums = published("v0.5.8", Object.values(RELEASE), { sums: null });
	const cliOnly = published("v0.5.8", ARCHIVES);
	try {
		const a = cli("--full", "--public", "v0.5.8", V, "--base", base(noSums));
		const b = cli("--cli", "--public", "v0.5.8", V, "--base", base(cliOnly));
		assert.deepEqual(
			[
				a.status,
				a.errors.includes("::error::SHA256SUMS is not attached"),
				b.status,
				b.errors,
			],
			[1, true, 0, []],
		);
	} finally {
		cleanup(noSums, cliOnly);
	}
});

test("a nightly's --full --public takes its channel from the version and passes on the nightly set", () => {
	const tag = `v${NV}`;
	const dir = published(tag, Object.values(NIGHTLY));
	try {
		const r = cli("--full", "--public", tag, NV, "--base", base(dir));
		assert.deepEqual(
			[r.status, r.stdout, r.errors],
			[
				0,
				`${tag}: the nightly set of 19 files and SHA256SUMS, exactly, each matching it\n`,
				[],
			],
		);
	} finally {
		cleanup(dir);
	}
});

test("the CLI without a folder or a version exits 2 with its usage", () => {
	const r = cli("--full", "--dir");
	assert.deepEqual(
		[
			r.status,
			r.stderr.startsWith("usage: release-complete.mjs [--cli | --full]"),
		],
		[2, true],
	);
});
