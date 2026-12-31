// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { openHome } from "./home-marker.js";
import {
	APP_OWNERS,
	appOwnerOf,
	effectiveUpdateChannel,
	isNightlyBuild,
	isUpdateChannel,
	leavingNightlyNote,
	nightlyBlockedBy,
	nightlyBlockedText,
	readUpdateChannel,
	updateOwner,
	writeUpdateChannel,
} from "./update-channel.js";

function makeTmpDir(): string {
	const dir = join(
		tmpdir(),
		`prismalens-update-channel-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
	);
	mkdirSync(dir, { recursive: true });
	openHome(dir);
	mkdirSync(join(dir, "config"), { recursive: true });
	mkdirSync(join(dir, "cache/update"), { recursive: true });
	return dir;
}

describe("isUpdateChannel", () => {
	it("recognizes valid channel values", () => {
		expect(isUpdateChannel("stable")).toBe(true);
		expect(isUpdateChannel("nightly")).toBe(true);
		expect(isUpdateChannel("beta")).toBe(false);
		expect(isUpdateChannel(null)).toBe(false);
		expect(isUpdateChannel(123)).toBe(false);
	});
});

describe("readUpdateChannel", () => {
	it("returns stable when no file exists", () => {
		const dir = makeTmpDir();
		try {
			expect(readUpdateChannel(dir, {})).toBe("stable");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("returns nightly when the channel file specifies nightly", () => {
		const dir = makeTmpDir();
		try {
			writeFileSync(
				join(dir, "config/channel.json"),
				JSON.stringify({ channel: "nightly" }),
				"utf8",
			);
			expect(readUpdateChannel(dir, {})).toBe("nightly");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("returns stable on corrupt file or invalid channel like beta", () => {
		const dir = makeTmpDir();
		try {
			writeFileSync(join(dir, "config/channel.json"), "{not-json", "utf8");
			expect(readUpdateChannel(dir, {})).toBe("stable");

			writeFileSync(
				join(dir, "config/channel.json"),
				JSON.stringify({ channel: "beta" }),
				"utf8",
			);
			expect(readUpdateChannel(dir, {})).toBe("stable");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("lets PRISMALENS_UPDATE_CHANNEL override a stable file", () => {
		const dir = makeTmpDir();
		try {
			writeFileSync(
				join(dir, "config/channel.json"),
				JSON.stringify({ channel: "stable" }),
				"utf8",
			);
			expect(
				readUpdateChannel(dir, { PRISMALENS_UPDATE_CHANNEL: "Nightly" }),
			).toBe("nightly");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("falls through to the file when PRISMALENS_UPDATE_CHANNEL is invalid", () => {
		const dir = makeTmpDir();
		try {
			writeFileSync(
				join(dir, "config/channel.json"),
				JSON.stringify({ channel: "nightly" }),
				"utf8",
			);
			expect(
				readUpdateChannel(dir, { PRISMALENS_UPDATE_CHANNEL: "invalid" }),
			).toBe("nightly");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("writeUpdateChannel", () => {
	it("round-trips with readUpdateChannel and writes exact JSON format with newline", () => {
		const dir = makeTmpDir();
		try {
			writeUpdateChannel(dir, "nightly");
			expect(readUpdateChannel(dir, {})).toBe("nightly");

			const fs = require("node:fs");
			const content = fs.readFileSync(join(dir, "config/channel.json"), "utf8");
			expect(content).toBe('{"channel":"nightly"}\n');
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("creates a workspace that doesn't exist yet and writes the channel into it", () => {
		const root = mkdtempSync(join(tmpdir(), "pl-channel-new-"));
		const workspace = join(root, "not-yet", "workspace");
		try {
			writeUpdateChannel(workspace, "nightly");
			expect(
				readFileSync(join(workspace, "config/channel.json"), "utf8"),
			).toBe('{"channel":"nightly"}\n');
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	it("rejects a workspace path that is a file", () => {
		const root = mkdtempSync(join(tmpdir(), "pl-channel-file-"));
		const file = join(root, "a-file");
		writeFileSync(file, "x");
		try {
			expect(() => writeUpdateChannel(file, "nightly")).toThrow(`${file} is a file, not a folder; choose a folder with --home or PRISMALENS_HOME. Nothing was changed.`);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
});

// Every owner a copy can have (#1239 (a)).
const OWNERS = [
	["npm", null, null],
	["native-nsis", null, null],
	["native-dmg", null, null],
	["native-deb", null, null],
	["native-appimage", null, null],
	["installer", null, null],
	["homebrew", null, null, "nightly"],
	["scoop", null, null, "nightly"],
	[
		"unknown",
		"unknown_owner",
		"PrismaLens can't tell how this copy was installed, so it follows stable. To follow nightly, install the .exe, .dmg or .deb installer from the release page.",
	],
] as const;

// Every owner but the npm CLI can be an app's.
const APP = OWNERS.slice(1).map(([owner]) => owner);

describe("the owner table (#1239)", () => {
	it("names the app owners", () => {
		expect([...APP_OWNERS].sort()).toEqual([
			"dev",
			"homebrew",
			"installer",
			"native-appimage",
			"native-deb",
			"native-dmg",
			"native-nsis",
			"portable",
			"scoop",
			"unknown",
		]);
	});

 it("defaults a freshly installed nightly script runtime to nightly and honors a saved stable preference", () => {
  const dir = makeTmpDir();
  try {
   const version = "0.5.10-nightly.20260101.1";
   expect(effectiveUpdateChannel(dir, "installer", {}, version)).toBe("nightly");
   writeUpdateChannel(dir, "stable");
   expect(effectiveUpdateChannel(dir, "installer", {}, version)).toBe("stable");
  } finally {
   rmSync(dir, { recursive: true, force: true });
  }
 });

	it.each(OWNERS)(
		"%s: blocked by %s, saying so, and a saved nightly reads accordingly",
		(owner, block, text) => {
			expect(nightlyBlockedBy(owner)).toBe(block);
			expect(nightlyBlockedText(owner)).toBe(text);
			const dir = makeTmpDir();
			try {
				writeUpdateChannel(dir, "nightly");
				expect(effectiveUpdateChannel(dir, owner, {})).toBe(
					block === null ? "nightly" : "stable",
				);
			} finally {
				rmSync(dir, { recursive: true, force: true });
			}
		},
	);

	it.each(APP)(
		"a backend the app spawns takes %s from PRISMALENS_APP_OWNER",
		(owner) => {
			const env = {
				PRISMALENS_RUN_MODE: "electron",
				PRISMALENS_APP_OWNER: owner,
			};
			expect(appOwnerOf(env)).toBe(owner);
			expect(updateOwner(env, "/usr/bin/node")).toBe(owner);
		},
	);

	it.each([undefined, "", "npm", "native", "electron"])(
		"a spawned backend given %j as its app owner is unknown",
		(value) => {
			const env = {
				PRISMALENS_RUN_MODE: "electron",
				PRISMALENS_APP_OWNER: value,
			};
			expect(appOwnerOf(env)).toBe("unknown");
			expect(updateOwner(env, "/usr/bin/node")).toBe("unknown");
		},
	);

	it.each([
		[{}, "/usr/bin/node", "npm"],
		[{ PRISMALENS_INSTALL: "standalone" }, "/x/node", "installer"],
		[{}, "/opt/homebrew/Cellar/prismalens/0.9.0/bin/node", "homebrew"],
		[{}, "C:\\u\\scoop\\apps\\prismalens\\current\\node.exe", "scoop"],
	] as const)(
		"outside the app, %j at %s is owned by %s, whatever PRISMALENS_APP_OWNER says",
		(env, execPath, owner) => {
			expect(
				updateOwner({ ...env, PRISMALENS_APP_OWNER: "native-dmg" }, execPath),
			).toBe(owner);
		},
	);
});

describe("leavingNightlyNote", () => {
	it("returns null when current is not a prerelease", () => {
		expect(leavingNightlyNote("0.5.3", "0.5.2")).toBe(null);
	});

	it("returns null when current is nightly and stable is newer", () => {
		expect(leavingNightlyNote("0.5.4-nightly.20261111.7", "0.5.4")).toBe(null);
	});

	it("returns the exact warning string when stable is older", () => {
		const note = leavingNightlyNote("0.5.4-nightly.20261111.7", "0.5.3");
		expect(note).toBe(
			"You're on nightly 0.5.4-nightly.20261111.7 and stable 0.5.3 is older. A nightly may have migrated your workspace past an older release, so this install stays on 0.5.4-nightly.20261111.7 and moves to stable when 0.5.4 or later ships.",
		);
	});

	it("returns the exact warning string without the stable comparison when stable is null", () => {
		const note = leavingNightlyNote("0.5.4-nightly.20261111.7", null);
		expect(note).toBe(
			"You're on nightly 0.5.4-nightly.20261111.7. A nightly may have migrated your workspace past an older release, so this install stays on 0.5.4-nightly.20261111.7 and moves to stable when 0.5.4 or later ships.",
		);
	});
});

describe("isNightlyBuild", () => {
	it("is true only for a nightly prerelease version", () => {
		expect(isNightlyBuild("0.5.6-nightly.20261111.1")).toBe(true);
		expect(isNightlyBuild("0.5.5")).toBe(false);
		expect(isNightlyBuild("0.6.0-rc.1")).toBe(false);
		expect(isNightlyBuild("not a version")).toBe(false);
	});
});
