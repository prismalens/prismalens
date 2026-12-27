#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Stage the packed `prismalens` package as resources/prismalens.asar, installed
 * from the shrinkwrap it carries, laid out as a global install, so the launcher runs
 * exactly the artifact the npm channel ships (the invariant on #83: one server,
 * two distribution channels).
 *
 * One archive, not ~20k loose files: Explorer's Extract All failed on paths past
 * MAX_PATH and the app lost a migration (#673 w53). Electron-as-Node reads the
 * asar; the native `.node` files and node-pty's platform package sit unpacked beside it.
 */

import { execFileSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	renameSync,
	rmSync,
	statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createPackageWithOptions } from "@electron/asar";
import { installApp } from "../../../scripts/lib/app-lock.mjs";
import {
	addLicences,
	agentSdkProblems,
	assertLicences,
	hollowPackages,
	missingLicences,
	prune,
} from "../../../scripts/lib/node-modules-tree.mjs";
import { installWithRetry } from "../../../scripts/lib/npm-install-retry.mjs";
import { pruneDesktopCompilers } from "./sqlite-compilers.mjs";

const here = fileURLToPath(new URL(".", import.meta.url));
const repoRoot = resolve(here, "../../..");
const resources = resolve(here, "../resources");
const asar = join(resources, "prismalens.asar");
const tmp = mkdtempSync(join(tmpdir(), "pl-desktop-"));

execFileSync(
	"node",
	[join(repoRoot, "scripts/pack-cli.mjs"), "--skip-build", "--out", tmp],
	{
		stdio: "inherit",
	},
);
const tarball = readdirSync(tmp).find((f) => f.endsWith(".tgz"));
if (!tarball) throw new Error(`pack-cli.mjs produced no tarball in ${tmp}`);

// Installed from the shrinkwrap the tarball carries, as the standalone archives are.
// On Windows npm is `npm.cmd`, which Node will not spawn without a shell.
const pkg = join(tmp, "prismalens");
installApp(join(tmp, tarball), pkg, {
	npm:
		process.platform === "win32"
			? { command: "cmd.exe", args: ["/d", "/c", "npm"] }
			: { command: "npm", args: [] },
	install: installWithRetry,
	env: process.env,
});
// No @electron/rebuild: better-sqlite3 13's prebuild is N-API, so the copy npm
// installed loads under Electron's Node ABI as it is (#762).

const hollow = hollowPackages(pkg);
if (hollow.length > 0)
	throw new Error(`npm left packages empty: ${hollow.join(", ")}`);
const licences = resolve(here, "../licences");
addLicences(join(pkg, "node_modules"), licences);
const pruned = prune(join(pkg, "node_modules"));
const omitted = pruneDesktopCompilers(join(pkg, "node_modules"));
console.log(
	`Omitted ${omitted} non-SQLite Prisma compilers from the desktop app`,
);
const sdk = agentSdkProblems(pkg);
if (sdk.length > 0) throw new Error(sdk.join("\n"));
assertLicences(join(pkg, "node_modules"), licences);
const missing = missingLicences(pkg);
if (missing.length > 0)
	throw new Error(
		`the desktop build carries no licence text for: ${missing.join(", ")}`,
	);

// The package sits one level down in the archive: electron-builder drops a
// top-level node_modules from extraResources, and the unpacked tree mirrors it.
const root = join(tmp, "asar-root");
mkdirSync(root);
renameSync(pkg, join(root, "prismalens"));
rmSync(resources, { recursive: true, force: true });
// node-pty's platform package unpacks whole: its worker script, spawn-helper and
// conpty.dll run from real paths, and the API loads it from there (#931).
await createPackageWithOptions(root, asar, {
	unpack: "*.node",
	unpackDir: "**/node_modules/@lydell/node-pty-*",
});
rmSync(tmp, { recursive: true, force: true });
console.log(
	`staged ${asar} (${(statSync(asar).size / 1e6).toFixed(0)} MB; pruned ${pruned} files)`,
);
