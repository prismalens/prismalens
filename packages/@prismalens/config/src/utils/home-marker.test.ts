// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { spawn } from "node:child_process";
import {
	mkdtempSync,
	mkdirSync,
	readFileSync,
	readdirSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";
import {
	inspectHome,
	openHome,
	readHomeMarker,
	setAsideHome,
	setAsideName,
} from "./home-marker.js";

const scratch = mkdtempSync(join(tmpdir(), "pl-home-marker-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

it("creates and reads a marker as the only entry in a fresh home", () => {
	const home = join(scratch, "created");
	expect(inspectHome(home)).toEqual({ kind: "fresh" });
	expect(readHomeMarker(home)).toBeNull();
	const marker = openHome(home);
	expect(marker).toEqual({
		format: 1,
		instanceId: expect.stringMatching(
			/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
		),
		port: 6473,
		createdBy: "unknown",
		createdAt: expect.any(String),
	});
	expect(new Date(marker.createdAt).toISOString()).toBe(marker.createdAt);
	expect(readdirSync(home)).toEqual(["home.json"]);
	expect(JSON.parse(readFileSync(join(home, "home.json"), "utf8"))).toEqual(
		marker,
	);
	expect(readHomeMarker(home)).toEqual(marker);
});

it("leaves a live child process's staging file while creating the marker", () => {
	const home = join(scratch, "live");
	mkdirSync(home);
	const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
		stdio: "ignore",
	});
	try {
		if (!child.pid) throw new Error("child did not start");
		const staging = join(home, `home.json.${child.pid}.tmp`);
		writeFileSync(staging, "child staging");
		expect(inspectHome(home)).toEqual({ kind: "fresh" });
		openHome(home);
		expect(readFileSync(staging, "utf8")).toBe("child staging");
	} finally {
		child.kill();
	}
});

it("moves a legacy home byte-for-byte to its UTC dated name", () => {
	const home = join(scratch, "legacy");
	mkdirSync(home);
	writeFileSync(join(home, "prismalens.db"), Buffer.from([0, 1, 255]));
	const date = new Date("2026-01-02T23:59:00Z");
	const destination = `${home}-0.5-20260102`;
	expect(setAsideName(`${home}/`, date)).toBe(destination);
	expect(setAsideHome(home, date)).toBe(destination);
	expect(readFileSync(join(destination, "prismalens.db"))).toEqual(
		Buffer.from([0, 1, 255]),
	);
	expect(inspectHome(home)).toEqual({ kind: "fresh" });
});

it.each([
	[
		"foreign",
		"notes.txt",
		"notes",
		(home: string) =>
			`${home} isn't empty and isn't a PrismaLens home; choose a new or empty folder. Nothing was changed.`,
	],
	[
		"newer",
		"home.json",
		'{"format":2}',
		(home: string) =>
			`This PrismaLens home at ${home} was made by a newer version (format 2); open it with that version or set PRISMALENS_HOME to another folder. Nothing was changed.`,
	],
	[
		"damaged",
		"home.json",
		"{",
		(home: string) =>
			`${join(home, "home.json")} is not JSON; set PRISMALENS_HOME to another folder, or restore the file. Nothing was changed.`,
	],
	[
		"legacy",
		"prismalens.db",
		"database",
		(home: string) =>
			`${home} holds a PrismaLens 0.5 workspace, which 0.6.0 doesn't open. Nothing was changed. To start fresh, move it aside with "pl reset --set-aside" (renames it to ${home}-0.5-<yyyymmdd>), or set PRISMALENS_HOME to another folder. To keep using it, install PrismaLens 0.5 again.`,
	],
] as const)(
	"refuses a %s home without changing its bytes",
	(kind, name, contents, message) => {
		const home = join(scratch, kind);
		mkdirSync(home);
		writeFileSync(join(home, name), contents);
		const state = inspectHome(home);
		expect(state).toMatchObject({
			kind: "refused",
			error: { name: "HomeRefusedError", kind, home, message: message(home) },
		});
		expect(() => openHome(home)).toThrow(message(home));
		expect(readdirSync(home)).toEqual([name]);
		expect(readFileSync(join(home, name), "utf8")).toBe(contents);
	},
);
