// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveLauncher, servicePath } from "./service-unit.js";

const node = (root: string, version: string, name = "prismalens") =>
	`${root}/Cellar/${name}/${version}/libexec/node/bin/node`;
const script = (root: string, version: string, name = "prismalens") =>
	`${root}/Cellar/${name}/${version}/libexec/app/dist/bin/prismalens.js`;

describe("the Homebrew service's launcher", () => {
	const launcher = (linkedTo: string | null, name = "prismalens") =>
		resolveLauncher({
			channel: "homebrew",
			argv1: script("/opt/homebrew", "0.5.1", name),
			execPath: node("/opt/homebrew", "0.5.1", name),
			installerBinDir: null,
			realpath: (path) => {
				if (path !== "/opt/homebrew/bin/pl" || !linkedTo) throw new Error(`ENOENT ${path}`);
				return linkedTo;
			},
		});

	it("is the linked pl, which a switch between the stable and nightly formulas moves", () => {
		expect(launcher("/opt/homebrew/Cellar/prismalens/0.5.1/libexec/bin/pl")).toBe("/opt/homebrew/bin/pl");
		expect(launcher("/opt/homebrew/Cellar/prismalens-nightly/0.5.1/libexec/bin/pl", "prismalens-nightly")).toBe(
			"/opt/homebrew/bin/pl",
		);
	});
	it("is the formula's opt path when bin/pl is missing or belongs to another install", () => {
		expect(launcher(null)).toBe("/opt/homebrew/opt/prismalens/bin/pl");
		expect(launcher("/opt/homebrew/lib/node_modules/prismalens/bin/pl")).toBe("/opt/homebrew/opt/prismalens/bin/pl");
	});
	it("gets a PATH whose node dir is the formula's opt path, not the versioned Cellar", () => {
		expect(servicePath("/usr/bin", node("/opt/homebrew", "0.5.1"))).toBe(
			"/usr/bin:/opt/homebrew/opt/prismalens/libexec/node/bin:/opt/homebrew/bin:/usr/local/bin:/bin",
		);
	});
});

describe.skipIf(process.platform === "win32")("a Cellar on disk (skipped on Windows: no Homebrew)", () => {
	let root: string;
	const link = (target: string, path: string) => {
		mkdirSync(dirname(path), { recursive: true });
		rmSync(path, { force: true });
		symlinkSync(target, path);
	};
	/** What the formula's install and brew's link step leave behind. */
	const pour = (version: string) => {
		const keg = join(root, "Cellar/prismalens", version);
		mkdirSync(join(keg, "libexec/bin"), { recursive: true });
		writeFileSync(join(keg, "libexec/bin/pl"), `#!/bin/sh\necho ${version}\n`);
		chmodSync(join(keg, "libexec/bin/pl"), 0o755);
		link("../libexec/bin/pl", join(keg, "bin/pl"));
		link(`../Cellar/prismalens/${version}`, join(root, "opt/prismalens"));
		link(`../Cellar/prismalens/${version}/bin/pl`, join(root, "bin/pl"));
	};
	beforeEach(() => {
		root = realpathSync(mkdtempSync(join(tmpdir(), "pl-brew-")));
	});
	afterEach(() => rmSync(root, { recursive: true, force: true }));

	it.each([
		["linked", false],
		["unlinked", true],
	])("the launcher of a %s formula runs the new version after brew upgrade removes the old keg", (_, unlinked) => {
		pour("0.5.1");
		if (unlinked) rmSync(join(root, "bin/pl"));
		const launcher = resolveLauncher({
			channel: "homebrew",
			argv1: script(root, "0.5.1"),
			execPath: node(root, "0.5.1"),
			installerBinDir: null,
		});
		pour("0.5.2");
		rmSync(join(root, "Cellar/prismalens/0.5.1"), { recursive: true });
		expect(spawnSync(launcher, { encoding: "utf8" }).stdout).toBe("0.5.2\n");
	});
});
