// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path, { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { homeRootCases } from "../../../../../scripts/install/home-roots.mjs";
import {
	devHome,
	HomePathsError,
	homePaths,
	inside,
	overlapMessage,
	relativeHomeMessage,
	retiredWorkspaceMessage,
	sourceCheckout,
	TEST_HOME_MESSAGE,
	testRootMessage,
} from "./home-paths.js";

const root = mkdtempSync(join(tmpdir(), "home-paths-"));
const refusal = (fn: () => unknown) => {
	try {
		fn();
	} catch (error) {
		expect(error).toBeInstanceOf(HomePathsError);
		return (error as Error).message;
	}
	throw new Error("expected a refusal");
};

describe("homePaths, against scripts/install/home-roots.json", () => {
	for (const c of homeRootCases(root)) {
		it(`${c.name}: ${c.message ? "refused with the table's message" : "resolves the table's home and install folder"}`, () => {
			const resolve = () =>
				homePaths(c.env, process.platform, { packed: true, homedir: c.user });
			if (c.message) {
				expect(refusal(resolve)).toBe(c.message);
			} else {
				const roots = resolve();
				expect([roots.home, roots.installDir, roots.npmDir]).toEqual([
					c.home,
					c.install,
					join(c.install as string, "npm"),
				]);
			}
		});
	}

	it("each message function prints the table's text", () => {
		const [retired, relative, overlap] = homeRootCases(root).filter((c) =>
			/retired|relative|equal to/.test(c.name),
		);
		expect([
			retiredWorkspaceMessage(join(root, "old", "workspace")),
			relativeHomeMessage("relative/home"),
			overlapMessage(join(root, "shared"), join(root, "shared")),
		]).toEqual([retired?.message, relative?.message, overlap?.message]);
	});
});

describe("homePaths resolution rules", () => {
	const user = join(root, "user");

	it("a home reached through a link into the install folder is refused as an overlap", () => {
		const install = join(root, "linked", "install");
		mkdirSync(join(install, "inner"), { recursive: true });
		const link = join(root, "linked", "home-link");
		symlinkSync(join(install, "inner"), link, "junction");
		const env = { PRISMALENS_HOME: link, PRISMALENS_INSTALL_DIR: install };
		expect(refusal(() => homePaths(env, process.platform, { packed: true }))).toBe(
			overlapMessage(link, install),
		);
	});

	it("compares Windows paths without case, off Windows too", () => {
		const env = { PRISMALENS_HOME: "C:\\Data\\PL", PRISMALENS_INSTALL_DIR: "c:\\data" };
		expect(refusal(() => homePaths(env, "win32", { packed: true, homedir: "C:\\Users\\u" }))).toBe(
			overlapMessage("C:\\Data\\PL", "c:\\data"),
		);
		expect(inside("C:\\Users\\u\\.prismalens", "c:\\users\\U", "win32")).toBe(true);
		expect(inside("/home/U/x", "/home/u", "linux")).toBe(false);
	});

	it("drops a trailing separator from PRISMALENS_HOME but keeps a root", () => {
		const env = { PRISMALENS_HOME: "/srv/pl/", PRISMALENS_INSTALL_DIR: "/opt/i" };
		expect(homePaths(env, "linux", { packed: true, homedir: "/home/u" }).home).toBe("/srv/pl");
		const atRoot = { PRISMALENS_HOME: "/", PRISMALENS_INSTALL_DIR: "/opt/i" };
		expect(refusal(() => homePaths(atRoot, "linux", { packed: true, homedir: "/home/u" }))).toBe(
			overlapMessage("/", "/opt/i"),
		);
	});

	it("a source build defaults to ~/.prismalens-dev/<checkout>-<sha8 of its path>, with userData in it", () => {
		const checkout = "/src/prismalens";
		const sha8 = createHash("sha256").update(checkout).digest("hex").slice(0, 8);
		const roots = homePaths({}, "linux", { packed: false, checkout, homedir: "/home/u" });
		expect([roots.home, roots.desktopProfile, roots.logs]).toEqual([
			`/home/u/.prismalens-dev/prismalens-${sha8}`,
			`/home/u/.prismalens-dev/prismalens-${sha8}/desktop`,
			`/home/u/.prismalens-dev/prismalens-${sha8}/logs`,
		]);
		expect(devHome("/home/u", "/src/other", path.posix)).not.toBe(roots.home);
	});

	it("a packed build keeps Electron's own userData unless PRISMALENS_HOME is set, then uses H/desktop", () => {
		const plain = homePaths({}, "linux", { packed: true, homedir: "/home/u" });
		const set = homePaths(
			{ PRISMALENS_HOME: "/srv/pl" },
			"linux",
			{ packed: true, homedir: "/home/u" },
		);
		expect([plain.home, plain.desktopProfile, set.desktopProfile]).toEqual([
			"/home/u/.prismalens",
			null,
			"/srv/pl/desktop",
		]);
	});

	it("places an agent instance at H/agents/instances/<id>", () => {
		const roots = homePaths({ PRISMALENS_HOME: "/srv/pl" }, "linux", { packed: true });
		expect(roots.agentInstance("abc")).toBe("/srv/pl/agents/instances/abc");
	});

	it("finds this checkout from its own module, and none from outside one", () => {
		const repo = fileURLToPath(new URL("../../../../../", import.meta.url));
		expect(sourceCheckout(fileURLToPath(new URL(".", import.meta.url)))).toBe(
			path.resolve(repo),
		);
		expect(sourceCheckout(root)).toBeNull();
		expect(homePaths({}, process.platform, { checkout: null, homedir: user }).home).toBe(
			join(user, ".prismalens"),
		);
	});
});

describe("the test guard", () => {
	const runRoot = join(root, "run");

	it("refuses a test process with no PRISMALENS_HOME", () => {
		expect(refusal(() => homePaths({ VITEST: "true" }, "linux"))).toBe(TEST_HOME_MESSAGE);
		expect(TEST_HOME_MESSAGE).toBe("tests must set PRISMALENS_HOME to a temporary directory");
	});

	it("refuses a home outside the run root, and any home when the run root is unset", () => {
		const outside = { JEST_WORKER_ID: "1", PRISMALENS_HOME: "/home/u/.prismalens", PRISMALENS_TEST_ROOT: runRoot };
		expect(refusal(() => homePaths(outside, process.platform))).toBe(
			testRootMessage("/home/u/.prismalens", runRoot),
		);
		const unset = { VITEST: "true", PRISMALENS_HOME: join(runRoot, "h") };
		expect(refusal(() => homePaths(unset, process.platform))).toBe(
			"tests must run under the harness run root (PRISMALENS_TEST_ROOT unset); add vitest.home.mts to this project's Vitest config",
		);
	});

	it("accepts a home inside the run root", () => {
		const env = {
			VITEST: "true",
			PRISMALENS_HOME: join(runRoot, "h"),
			PRISMALENS_INSTALL_DIR: join(runRoot, "i"),
			PRISMALENS_TEST_ROOT: runRoot,
		};
		expect(homePaths(env, process.platform).home).toBe(join(runRoot, "h"));
	});

	it("this test file runs with a harness home under the run root, beside its own install folder", () => {
		const { PRISMALENS_HOME, PRISMALENS_INSTALL_DIR, PRISMALENS_TEST_ROOT } = process.env;
		expect(inside(PRISMALENS_HOME as string, PRISMALENS_TEST_ROOT as string)).toBe(true);
		expect(homePaths().installDir).toBe(PRISMALENS_INSTALL_DIR);
		expect(inside(tmpdir(), PRISMALENS_TEST_ROOT as string)).toBe(true);
	});
});
