// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { type OwnerEvidence, resolveAppOwner } from "./owner.js";

const MAC = "/Applications/PrismaLens.app/Contents/MacOS/PrismaLens";
const SCOOP =
	"C:\\Users\\ada\\scoop\\apps\\prismalens-app\\current\\PrismaLens.exe";

/** A copy with no evidence at all; each case adds what its layout leaves behind. */
const evidence = (over: Partial<OwnerEvidence>): OwnerEvidence => ({
	platform: "darwin",
	execPath: MAC,
	stamp: "zip",
	installedByScript: () => false,
	caskRecord: () => false,
	version: "0.9.0",
	...over,
});
/** A Caskroom that records exactly 0.9.0. */
const cask = (version: string) => version === "0.9.0";

describe("resolveAppOwner (#1239)", () => {
	it.each([
		["nsis", "win32", "C:\\p\\PrismaLens.exe", "native-nsis"],
		["dmg", "darwin", MAC, "native-dmg"],
		["deb", "linux", "/opt/PrismaLens/prismalens", "native-deb"],
	] as const)(
		"a %s stamp on %s at %s is %s",
		(stamp, platform, execPath, owner) => {
			expect(resolveAppOwner(evidence({ stamp, platform, execPath }))).toBe(
				owner,
			);
		},
	);

	it("identifies an unpacked Windows ZIP as portable", () => {
		expect(resolveAppOwner(evidence({ platform: "win32", execPath: "C:/Downloads/PrismaLens.exe" }))).toBe("portable");
	});

	it("identifies an unpackaged development build", () => {
		expect(resolveAppOwner(evidence({ stamp: null, development: true }))).toBe("dev");
	});

	it("is native-dmg for a cask later replaced by the dmg: the stamp wins over the record", () => {
		expect(resolveAppOwner(evidence({ stamp: "dmg", caskRecord: cask }))).toBe(
			"native-dmg",
		);
	});

	it("is homebrew for a dmg later replaced by the cask: a zip stamp with a Caskroom record", () => {
		expect(resolveAppOwner(evidence({ caskRecord: cask }))).toBe("homebrew");
	});

 it("requires the matching cask bundle name even when a receipt records this version", () => {
  expect(resolveAppOwner(evidence({
   execPath: "/Applications/PrismaLens Copy.app/Contents/MacOS/PrismaLens",
   caskRecord: cask,
  }))).toBe("portable");
 });

 it("looks up only the nightly cask for the nightly bundle", () => {
  const version = "0.9.0-nightly.20261207.1";
  const seen: unknown[][] = [];
  const caskRecord = (...args: unknown[]) => {
   seen.push(args);
   return true;
  };
  expect(resolveAppOwner(evidence({
   execPath: "/Applications/PrismaLens Nightly.app/Contents/MacOS/PrismaLens",
   version,
   caskRecord,
  }))).toBe("homebrew");
  expect(seen).toEqual([[version, "prismalens-app@nightly"]]);
 });

	it("is portable when the Caskroom record names another version", () => {
		expect(
			resolveAppOwner(evidence({ caskRecord: cask, version: "0.9.1" })),
		).toBe("portable");
	});

	it("is portable for a zip bundle outside /Applications beside a Caskroom record", () => {
		expect(
			resolveAppOwner(
				evidence({
					execPath: "/Users/ada/PrismaLens.app/Contents/MacOS/PrismaLens",
					caskRecord: cask,
				}),
			),
		).toBe("portable");
	});

	it("is installer when the script's receipt names this bundle", () => {
		expect(
			resolveAppOwner(
				evidence({
					platform: "linux",
					execPath: "/home/ada/.local/share/prismalens/desktop/app/prismalens",
					installedByScript: () => true,
				}),
			),
		).toBe("installer");
	});

	it("is portable for a script bundle copied to another path", () => {
		expect(
			resolveAppOwner(
				evidence({
					platform: "linux",
					execPath: "/home/ada/Downloads/app/prismalens",
					installedByScript: () => false,
				}),
			),
		).toBe("portable");
	});

	it("is scoop under apps\\prismalens-app\\current", () => {
		expect(
			resolveAppOwner(evidence({ platform: "win32", execPath: SCOOP })),
		).toBe("scoop");
	});

	const win32 = (execPath: string) =>
		resolveAppOwner(evidence({ platform: "win32", execPath }));

	it("is scoop under Scoop's version folder, where no_junction runs it from", () => {
		expect(
			win32("C:\\Users\\ada\\scoop\\apps\\prismalens-app\\0.9.0\\PrismaLens.exe"),
		).toBe("scoop");
	});

	it("is portable under prismalens-app\\<version> with no Scoop apps parent", () => {
		expect(win32("D:\\tools\\prismalens-app\\0.9.0\\PrismaLens.exe")).toBe(
			"portable",
		);
	});

	it("is portable under a Scoop folder that is neither current nor a version", () => {
		expect(
			win32("C:\\Users\\ada\\scoop\\apps\\prismalens-app\\old\\PrismaLens.exe"),
		).toBe("portable");
	});

	it("is portable for a Scoop app moved out of that folder", () => {
		expect(
			resolveAppOwner(
				evidence({ platform: "win32", execPath: "D:\\tools\\PrismaLens.exe" }),
			),
		).toBe("portable");
	});

	it("identifies a legacy Windows bundle by its matching installer receipt", () => {
		expect(resolveAppOwner(evidence({
			platform: "win32",
			execPath: "C:/Users/ada/prismalens/desktop/0.5.6/PrismaLens.exe",
			stamp: null,
			installedByScript: () => true,
		}))).toBe("installer");
	});

	it("keeps a legacy bundle unknown without an installer receipt", () => {
		const records = { installedByScript: () => false, caskRecord: cask };
		expect(
			resolveAppOwner(
				evidence({
					stamp: null,
					platform: "win32",
					execPath: SCOOP,
					...records,
				}),
			),
		).toBe("unknown");
	});
});
