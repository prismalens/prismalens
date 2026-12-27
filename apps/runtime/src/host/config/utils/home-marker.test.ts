// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { spawn, spawnSync } from "node:child_process";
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
import { ensureAppDataDir } from "./app-data.js";
import { homePaths } from "./home-paths.js";
import {
	damagedHomeMessage,
	legacyHomeMessage,
	resolvePort,
	inspectHome,
	openHome,
	readHomeMarker,
	setAsideHome,
	setAsideName,
	sourceCheckout,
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
		createdBy: "unknown+source",
		createdAt: expect.any(String),
	});
	expect(new Date(marker.createdAt).toISOString()).toBe(marker.createdAt);
	expect(readdirSync(home)).toEqual(["home.json"]);
	expect(JSON.parse(readFileSync(join(home, "home.json"), "utf8"))).toEqual(
		marker,
	);
	expect(readHomeMarker(home)).toEqual(marker);
});

it.each([
	"apps/desktop/release/linux-unpacked/resources/prismalens.asar/prismalens/dist/src/host/config/utils",
	"apps/desktop/release/linux-unpacked/resources/app.asar/node_modules/prismalens/dist/src/host/config/utils",
])("records the plain version when the app packaged at %s makes the home", (at) => {
	const home = join(scratch, `made-by-packaged-${at.split("/")[5]}`);
	const packaged = join(sourceCheckout() as string, at);
	expect(openHome(home, packaged).createdBy).toBe("unknown");
	expect(readHomeMarker(home)?.createdBy).toBe("unknown");
});

it.each(["src", "dist/src"])(
	"marks a home as made from source when the runtime's %s makes it",
	(tree) => {
		const home = join(scratch, `made-from-${tree.split("/")[0]}`);
		const from = join(
			sourceCheckout() as string,
			"apps/runtime",
			tree,
			"host/config/utils",
		);
		expect(openHome(home, from).createdBy).toBe("unknown+source");
	},
);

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
	expect(setAsideHome(home, date, join(scratch, "user"))).toBe(destination);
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


it("two creators paused before linking agree on one marker identity and port", async () => {
	const home = join(scratch, "race");
	const release = join(scratch, "release-creators");
	const moduleUrl = new URL("./home-marker.ts", import.meta.url).href;
	const program = `import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
const link = fs.linkSync;
fs.linkSync = (...args) => {
  process.send("staged");
  while (!fs.existsSync(process.argv[2])) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
  return link(...args);
};
syncBuiltinESMExports();
const { openHome } = await import(${JSON.stringify(moduleUrl)});
process.send(openHome(process.argv[1]));`;
	const children = [0, 1].map(() => spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", program, home, release], { stdio: ["ignore", "ignore", "pipe", "ipc"] }));
	try {
		await Promise.all(children.map((child) => new Promise<void>((resolve, reject) => {
			child.once("error", reject);
			child.once("exit", (code) => reject(new Error(`creator exited ${code}`)));
			child.once("message", (message) => {
				if (message !== "staged") { reject(new Error(`unexpected message: ${String(message)}`)); return; }
				resolve();
			});
		})));
		const markers = children.map((child) => new Promise<unknown>((resolve) => child.once("message", resolve)));
		writeFileSync(release, "go");
		const [first, second] = await Promise.all(markers);
		expect(first).toEqual(second);
		expect(first).toMatchObject({ instanceId: expect.stringMatching(/^[0-9a-f-]{36}$/i), port: 6473 });
		expect(first).toEqual(readHomeMarker(home));
		expect(readdirSync(home)).toEqual(["home.json"]);
	} finally { children.forEach((child) => child.kill()); }
}, 15000);

it("a dead creator's staging file is fresh and is removed when the marker is created", () => {
	const home = join(scratch, "dead-creator");
	mkdirSync(home);
	const child = spawnSync(process.execPath, ["-e", ""]);
	expect(child.status).toBe(0);
	const staging = join(home, `home.json.${child.pid}.tmp`);
	writeFileSync(staging, "unfinished");
	expect(inspectHome(home)).toEqual({ kind: "fresh" });
	const marker = openHome(home);
	expect(readHomeMarker(home)).toEqual(marker);
	expect(readdirSync(home)).toEqual(["home.json"]);
});

it("homePaths refuses an unchanged legacy home unless inspection is disabled", () => {
	const home = join(scratch, "paths-legacy");
	mkdirSync(home);
	const bytes = Buffer.from([0, 1, 255]);
	writeFileSync(join(home, "prismalens.db"), bytes);
	const env = { PRISMALENS_HOME: home };
	expect(() => homePaths(env)).toThrow(legacyHomeMessage(home));
	try { homePaths(env); throw new Error("expected refusal"); } catch (error) {
		expect(error).toMatchObject({ name: "HomeRefusedError", kind: "legacy", home, message: legacyHomeMessage(home) });
	}
	expect(homePaths(env, process.platform, { inspect: false }).marker).toBe(join(home, "home.json"));
	expect(readdirSync(home)).toEqual(["prismalens.db"]);
	expect(readFileSync(join(home, "prismalens.db"))).toEqual(bytes);
});

it("ensureAppDataDir creates only a marker in a fresh home", () => {
	const home = join(scratch, "ensure");
	const previous = process.env.PRISMALENS_HOME;
	process.env.PRISMALENS_HOME = home;
	try {
		expect(ensureAppDataDir()).toBe(home);
		expect(readdirSync(home)).toEqual(["home.json"]);
		expect(readHomeMarker(home)?.port).toBe(6473);
	} finally {
		if (previous === undefined) delete process.env.PRISMALENS_HOME;
		else process.env.PRISMALENS_HOME = previous;
	}
});

it.each([
	["invalid JSON", "{", "is not JSON"],
	["missing createdAt", JSON.stringify({ format: 1, instanceId: "01234567-89ab-4cde-8fab-0123456789ab", port: 6473, createdBy: "test" }), 'must hold {"format": 1, "instanceId": "<uuid>", "port": <1-65535>, "createdBy", "createdAt"}'],
])("refuses a damaged marker with %s and its exact message", (name, contents, why) => {
	const home = join(scratch, `damaged-${name}`);
	mkdirSync(home);
	writeFileSync(join(home, "home.json"), contents);
	expect(inspectHome(home)).toMatchObject({ kind: "refused", error: { kind: "damaged", home, message: damagedHomeMessage(home, why) } });
	expect(() => openHome(home)).toThrow(damagedHomeMessage(home, why));
	expect(readFileSync(join(home, "home.json"), "utf8")).toBe(contents);
});

it("resolvePort uses a valid override and otherwise the marker port", () => {
	const home = join(scratch, "port");
	const marker = openHome(home);
	writeFileSync(join(home, "home.json"), JSON.stringify({ ...marker, port: 8123 }));
	expect(resolvePort({ PRISMALENS_PORT: "8080" }, home)).toBe(8080);
	expect(readHomeMarker(home)?.port).toBe(8123);
	expect(resolvePort({}, home)).toBe(8123);
	expect(resolvePort({ PRISMALENS_PORT: "abc" }, home)).toBe(8123);
	expect(resolvePort({ PRISMALENS_PORT: "65536" }, home)).toBe(8123);
});


it("refuses to move the user's home and preserves its legacy entry", () => {
	const home = join(scratch, "user-home");
	mkdirSync(home);
	writeFileSync(join(home, "instance.json"), "legacy");
	expect(() => setAsideHome(home, undefined, home)).toThrow(`${home} is your home folder or a drive root, so PrismaLens won't move it; move its 0.5 files out yourself, or set PRISMALENS_HOME to another folder. Nothing was changed.`);
	expect(readdirSync(home)).toEqual(["instance.json"]);
	expect(readFileSync(join(home, "instance.json"), "utf8")).toBe("legacy");
});

it("refuses an unreadable legacy lock without moving the home", () => {
	const home = join(scratch, "unreadable-lock");
	mkdirSync(home);
	const lock = join(home, "prismalens.lock");
	writeFileSync(lock, "{");
	expect(() => setAsideHome(home, undefined, join(scratch, "user"))).toThrow(`${lock} can't be read, so it's unknown whether PrismaLens 0.5 is running on ${home}; quit PrismaLens 0.5, delete that file, and try again. Nothing was changed.`);
	expect(readdirSync(home)).toEqual(["prismalens.lock"]);
	expect(readFileSync(lock, "utf8")).toBe("{");
});

it("refuses a live legacy lock without moving the home", () => {
	const home = join(scratch, "held-lock");
	mkdirSync(home);
	const contents = JSON.stringify({ pid: process.pid, port: 6473, startedAt: "2026-01-01T00:00:00Z" });
	writeFileSync(join(home, "prismalens.lock"), contents);
	expect(() => setAsideHome(home, undefined, join(scratch, "user"))).toThrow(`PrismaLens 0.5 is running on ${home} (pid ${process.pid}); quit PrismaLens 0.5 first. Nothing was changed.`);
	expect(readdirSync(home)).toEqual(["prismalens.lock"]);
	expect(readFileSync(join(home, "prismalens.lock"), "utf8")).toBe(contents);
});

it("moves a legacy home with a stale lock", () => {
	const home = join(scratch, "stale-lock");
	mkdirSync(home);
	const child = spawnSync(process.execPath, ["-e", ""]);
	expect(child.status).toBe(0);
	const contents = JSON.stringify({ pid: child.pid, port: 6473, startedAt: "2026-01-01T00:00:00Z" });
	writeFileSync(join(home, "prismalens.lock"), contents);
	const destination = `${home}-0.5-20260102`;
	expect(setAsideHome(home, new Date("2026-01-02T00:00:00Z"), join(scratch, "user"))).toBe(destination);
	expect(readFileSync(join(destination, "prismalens.lock"), "utf8")).toBe(contents);
	expect(inspectHome(home)).toEqual({ kind: "fresh" });
});
