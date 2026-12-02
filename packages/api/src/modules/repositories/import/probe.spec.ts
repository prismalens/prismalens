// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { posix } from "node:path";
import { describe, expect, it } from "vitest";
import * as clock from "../../../core/clock.js";
import { FakeDisk } from "./__fixtures__/fake-disk.js";
import { parseMountinfo } from "./classify.js";
import { OpGate } from "./gate.js";
import { ProbeDrop, type ProbeEnv, walkLocal } from "./probe.js";

const MOUNTS = [
	"22 1 8:1 / / rw,relatime - ext4 /dev/sda1 rw",
	"30 22 0:40 / /srv/share rw - nfs srv:/share rw",
].join("\n");

const envFor = (disk: FakeDisk): ProbeEnv => ({
	ctx: { platform: "linux", fixedDrives: null, systemDrive: "C", mounts: parseMountinfo(MOUNTS), home: "/home/u" },
	gate: new OpGate(),
	io: disk.io,
	track: () => {},
	deadline: clock.now() + 5000,
	excluded: () => false,
	pathApi: posix,
	memo: new Map(),
});

describe("walkLocal (#1239 (b) 2)", () => {
	it("drops /w/link/share/project as other-drive when /w/link -> /srv puts it on an nfs mount, never lstat-ing /srv/share", async () => {
		const disk = new FakeDisk();
		disk.dir("/srv/share/project");
		disk.link("/w/link", "/srv");

		const got = await walkLocal(envFor(disk), "/w/link/share/project").catch((e: unknown) => e);

		expect(got).toBeInstanceOf(ProbeDrop);
		expect((got as ProbeDrop).why).toBe("other-drive");
		expect(disk.calls.filter((c) => c.path === "/srv/share")).toEqual([]);
		expect(disk.calls).toEqual([
			{ op: "lstat", path: "/w" },
			{ op: "lstat", path: "/w/link" },
			{ op: "readlink", path: "/w/link" },
		]);
	});
});
