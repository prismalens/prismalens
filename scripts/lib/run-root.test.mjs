// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import "./test-temp.mjs";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { after, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const LIB = JSON.stringify(new URL("./run-root.mjs", import.meta.url).href);
const CLI = fileURLToPath(new URL("../run-root.mjs", import.meta.url));
const WAIT = 'console.log("ready"); setInterval(() => {}, 1000);';

/** A fresh OS temp for the processes below, holding two things no reap may touch. */
function scratch() {
	const temp = mkdtempSync(join(tmpdir(), "pl-reap-"));
	mkdirSync(join(temp, "prismalens-test-caller"));
	writeFileSync(join(temp, "keep.txt"), "x");
	const env = { ...process.env, TMPDIR: temp, TEMP: temp, TMP: temp };
	delete env.PRISMALENS_TEST_ROOT;
	return { temp, env };
}
const KEPT = ["keep.txt", "prismalens-test-caller"];
const node = (code) => ["--input-type=module", "-e", code];

// A failed assertion skips a test's own kill, and a live child would hang the run.
const children = new Set();
after(() => {
	for (const child of children) child.kill("SIGKILL");
});

/** Starts a process and resolves once it prints "ready". */
async function start(args, env) {
	const child = spawn(process.execPath, args, {
		env,
		stdio: ["ignore", "pipe", "inherit"],
		windowsHide: true,
	});
	children.add(child);
	await once(child.stdout, "data");
	return child;
}
async function end(child, signal = "SIGKILL") {
	const closed = once(child, "close");
	child.kill(signal);
	await closed;
}
/** The next run: makes a root (which reaps first) and removes its own. */
function nextRun(env) {
	const run = spawnSync(
		process.execPath,
		node(`import { createRunRoot } from ${LIB}; createRunRoot().remove();`),
		{ env, encoding: "utf8", windowsHide: true },
	);
	assert.equal(run.status, 0, run.stderr);
}
const owner = node(
	`import { createRunRoot } from ${LIB}; createRunRoot(); ${WAIT}`,
);
const rootsIn = (temp) =>
	readdirSync(temp)
		.filter((name) => !KEPT.includes(name))
		.sort();

test("the next run leaves a live run's root and removes it once that run is killed", async () => {
	const { temp, env } = scratch();
	const child = await start(owner, env);
	const live = rootsIn(temp);
	assert.equal(live.length, 2);
	assert.equal(live[1], `${live[0]}.lock`);
	nextRun(env);
	assert.deepEqual(rootsIn(temp), live);
	await end(child);
	assert.deepEqual(rootsIn(temp), live);
	nextRun(env);
	assert.deepEqual(readdirSync(temp).sort(), KEPT);
});

test("a killed run's root stays while a process that holds it lives", async () => {
	const { temp, env } = scratch();
	const first = await start(owner, env);
	const live = rootsIn(temp);
	const worker = await start(
		node(
			`import { holdRunRoot } from ${LIB}; holdRunRoot(${JSON.stringify(join(temp, live[0]))}); ${WAIT}`,
		),
		env,
	);
	await end(first);
	nextRun(env);
	assert.deepEqual(rootsIn(temp), live);
	await end(worker);
	nextRun(env);
	assert.deepEqual(readdirSync(temp).sort(), KEPT);
});

test("a killed run's root stays while a root made any depth inside it lives", async () => {
	const { temp, env } = scratch();
	/** An owner whose root is made inside `outer`, as a wrapper's command makes one. */
	const ownerIn = async (outer) => {
		const tmp = join(outer, "tmp");
		const child = await start(owner, {
			...env,
			PRISMALENS_TEST_ROOT: outer,
			TMPDIR: tmp,
			TEMP: tmp,
			TMP: tmp,
		});
		const [name] = readdirSync(tmp).filter((n) => !n.endsWith(".lock"));
		return { child, root: join(tmp, name) };
	};
	const first = await start(owner, env);
	const live = rootsIn(temp);
	const middle = await ownerIn(join(temp, live[0]));
	const inner = await ownerIn(middle.root);
	await end(first);
	await end(middle.child);
	nextRun(env);
	assert.deepEqual(rootsIn(temp), live);
	assert.equal(readdirSync(join(inner.root, "tmp")).length, 0);
	await end(inner.child);
	nextRun(env);
	assert.deepEqual(readdirSync(temp).sort(), KEPT);
});

// Each level reports itself, then runs the next one under its own wrapper. Detached, so that on
// Windows killing a wrapper does not take the levels below it along.
const CHAIN = `
const { spawn } = require("node:child_process");
const { CHAIN, CLI, DEPTH, PRISMALENS_TEST_ROOT: root } = process.env;
console.log(JSON.stringify({ pids: [process.ppid, process.pid], root }));
if (Number(DEPTH) > 1)
	spawn(process.execPath, [CLI, process.execPath, "-e", CHAIN], {
		env: { ...process.env, DEPTH: String(Number(DEPTH) - 1) },
		stdio: ["ignore", "inherit", "inherit"],
		detached: true,
		windowsHide: true,
	});
setInterval(() => {}, 1000);
`;
const alive = (pid) => {
	try {
		return process.kill(pid, 0);
	} catch {
		return false;
	}
};
/** Kills a level's wrapper and command, and waits until both are gone. */
async function killLevel({ pids }) {
	for (const pid of pids) if (alive(pid)) process.kill(pid, "SIGKILL");
	while (pids.some(alive)) await delay(20);
}

test("run-root.mjs keeps every outer root of a live wrapper nested three deep", async (t) => {
	const { temp, env } = scratch();
	const outer = spawn(process.execPath, [CLI, process.execPath, "-e", CHAIN], {
		env: { ...env, CHAIN, CLI, DEPTH: "3" },
		stdio: ["ignore", "pipe", "inherit"],
		windowsHide: true,
	});
	const levels = [];
	t.after(() => Promise.all(levels.map(killLevel)));
	for await (const line of createInterface({ input: outer.stdout })) {
		levels.push(JSON.parse(line));
		if (levels.length === 3) break;
	}
	const [first, middle, inner] = levels;
	await killLevel(first);
	await killLevel(middle);
	nextRun(env);
	assert.deepEqual(
		levels.map(({ root }) => existsSync(root)),
		[true, true, true],
	);
	await killLevel(inner);
	nextRun(env);
	assert.deepEqual(readdirSync(temp).sort(), KEPT);
});

test("a process that ends by itself removes the root it owns", () => {
	const { temp, env } = scratch();
	const run = spawnSync(
		process.execPath,
		node(`import { ownRunRoot } from ${LIB}; ownRunRoot();`),
		{ env, encoding: "utf8", windowsHide: true },
	);
	assert.equal(run.status, 0, run.stderr);
	assert.deepEqual(readdirSync(temp).sort(), KEPT);
});

test("run-root.mjs passes on its command's exit code and removes the root", () => {
	const { temp, env } = scratch();
	const run = spawnSync(
		process.execPath,
		[CLI, process.execPath, "-e", "process.exit(3)"],
		{ env, encoding: "utf8", windowsHide: true },
	);
	assert.equal(run.status, 3, run.stderr);
	assert.deepEqual(readdirSync(temp).sort(), KEPT);
});

test("Vitest's global teardown removes its root and restores the environment", () => {
	const { temp, env } = scratch();
	const setup = JSON.stringify(
		new URL("../../vitest.home.global.mts", import.meta.url).href,
	);
	const run = spawnSync(
		process.execPath,
		node(
			`import setup from ${setup}; const teardown = setup(); teardown(); const { TMPDIR, TEMP, TMP, PRISMALENS_TEST_ROOT = null } = process.env; console.log(JSON.stringify([TMPDIR, TEMP, TMP, PRISMALENS_TEST_ROOT]));`,
		),
		{ env, encoding: "utf8", windowsHide: true },
	);
	assert.equal(run.status, 0, run.stderr);
	assert.deepEqual(JSON.parse(run.stdout), [temp, temp, temp, null]);
	assert.deepEqual(readdirSync(temp).sort(), KEPT);
});

// Windows ends a killed process without running its handlers; the reap above covers it.
const posix = {
	skip: process.platform === "win32" && "no POSIX signals on Windows",
};

test("a cancelled process removes the root it owns", posix, async () => {
	const { temp, env } = scratch();
	const child = await start(
		node(`import { ownRunRoot } from ${LIB}; ownRunRoot(); ${WAIT}`),
		env,
	);
	await end(child, "SIGTERM");
	assert.equal(child.signalCode, "SIGTERM");
	assert.deepEqual(readdirSync(temp).sort(), KEPT);
});

test(
	"a cancelled run-root.mjs ends its command and removes the root",
	posix,
	async () => {
		const { temp, env } = scratch();
		const child = await start([CLI, process.execPath, "-e", WAIT], env);
		await end(child, "SIGTERM");
		assert.equal(child.exitCode, 1);
		assert.deepEqual(readdirSync(temp).sort(), KEPT);
	},
);

const MARKER = ".prismalens-run-root";
const NAME = "prismalens-test-AbC123";
const stamp = (name, token = "00000000-0000-4000-8000-000000000000") =>
	`prismalens-run-root:${name}:${token}\n`;
const read = (path) => readFileSync(path, "utf8");

/** A root and lock file written by hand; every file in the root must survive a refused reap. */
function plant(temp, { lock = stamp(NAME), marker = stamp(NAME) } = {}) {
	const root = join(temp, NAME);
	mkdirSync(root);
	writeFileSync(join(root, "data.txt"), "mine");
	if (marker !== null) writeFileSync(join(root, MARKER), marker);
	writeFileSync(`${root}.lock`, lock);
	return root;
}

for (const [what, files] of [
	["an empty lock file and no marker", { lock: "", marker: null }],
	["an empty lock file and an empty marker", { lock: "", marker: "" }],
	["a lock file and no marker", { marker: null }],
	["a marker and an empty lock file", { lock: "" }],
	[
		"another token in the marker",
		{ marker: stamp(NAME, "11111111-1111-4111-8111-111111111111") },
	],
	[
		"a stamp naming another root",
		{
			lock: stamp("prismalens-test-zzzzzz"),
			marker: stamp("prismalens-test-zzzzzz"),
		},
	],
	["matching text that is no stamp", { lock: "x", marker: "x" }],
]) {
	test(`a folder with ${what} is not reaped`, () => {
		const { temp, env } = scratch();
		const root = plant(temp, files);
		nextRun(env);
		assert.equal(read(join(root, "data.txt")), "mine");
		assert.equal(existsSync(`${root}.lock`), true);
	});
}

test("a folder with a matching stamp and no holder is reaped", () => {
	const { temp, env } = scratch();
	plant(temp);
	nextRun(env);
	assert.deepEqual(readdirSync(temp).sort(), KEPT);
});

test("a symlink or junction in a root's place is not followed", () => {
	const { temp, env } = scratch();
	const target = mkdtempSync(join(tmpdir(), "pl-target-"));
	writeFileSync(join(target, "data.txt"), "mine");
	writeFileSync(join(target, MARKER), stamp(NAME));
	symlinkSync(target, join(temp, NAME), "junction");
	writeFileSync(join(temp, `${NAME}.lock`), stamp(NAME));
	nextRun(env);
	assert.deepEqual(readdirSync(target).sort(), [MARKER, "data.txt"]);
	assert.deepEqual(rootsIn(temp), [NAME, `${NAME}.lock`]);
});

test("reaping a root removes a link inside it and keeps the link's target", () => {
	const { temp, env } = scratch();
	const target = mkdtempSync(join(tmpdir(), "pl-target-"));
	writeFileSync(join(target, "data.txt"), "mine");
	const root = plant(temp);
	symlinkSync(target, join(root, "link"), "junction");
	nextRun(env);
	assert.deepEqual(readdirSync(temp).sort(), KEPT);
	assert.equal(read(join(target, "data.txt")), "mine");
});

test("a process's own live root survives its own reap", () => {
	const { temp, env } = scratch();
	const run = spawnSync(
		process.execPath,
		node(
			`import { existsSync } from "node:fs"; import { createRunRoot, holdRunRoot, reapRunRoots } from ${LIB};
			const run = createRunRoot(); holdRunRoot(run.root); reapRunRoots(); const next = createRunRoot();
			console.log(JSON.stringify([existsSync(run.root), existsSync(run.root + ".lock")])); next.remove(); run.remove();`,
		),
		{ env, encoding: "utf8", windowsHide: true },
	);
	assert.equal(run.status, 0, run.stderr);
	assert.deepEqual(JSON.parse(run.stdout), [true, true]);
	assert.deepEqual(readdirSync(temp).sort(), KEPT);
});

/** Runs `code` with a lock module that refuses every lock and records the descriptor it was given. */
function refused(code, env) {
	const stub = `export const tryLock = (fd) => { globalThis.refusedFd = fd; return false; };`;
	const hooks = `export async function resolve(specifier, context, next) {
		if (specifier !== "fs-native-extensions") return next(specifier, context);
		return { url: ${JSON.stringify(`data:text/javascript,${encodeURIComponent(stub)}`)}, shortCircuit: true };
	}`;
	const run = spawnSync(
		process.execPath,
		node(
			`import { register } from "node:module"; import { fstatSync } from "node:fs";
			register(${JSON.stringify(`data:text/javascript,${encodeURIComponent(hooks)}`)});
			const lib = await import(${LIB}); let message = null;
			try { ${code} } catch (error) { message = error.message; }
			let closed = null; try { fstatSync(globalThis.refusedFd); closed = false; } catch (error) { closed = error.code; }
			console.log(JSON.stringify({ message, closed }));`,
		),
		{ env, encoding: "utf8", windowsHide: true },
	);
	assert.equal(run.status, 0, run.stderr);
	return JSON.parse(run.stdout);
}

test("a root whose first lock is refused throws, closes it and leaves nothing", () => {
	const { temp, env } = scratch();
	const got = refused("lib.createRunRoot();", env);
	assert.match(got.message, /could not lock/);
	assert.equal(got.closed, "EBADF");
	assert.deepEqual(readdirSync(temp).sort(), KEPT);
});

test("a refused hold throws and closes its descriptor", () => {
	const { temp, env } = scratch();
	const root = plant(temp);
	const got = refused(`lib.holdRunRoot(${JSON.stringify(root)});`, env);
	assert.match(got.message, /is being removed by another run/);
	assert.equal(got.closed, "EBADF");
});

test("a root that can't be fully removed keeps its stamp for a later run", {
	skip:
		process.platform !== "win32" &&
		"only Windows refuses to remove a process's working folder",
}, async () => {
	const { temp, env } = scratch();
	const root = plant(temp);
	const busy = join(root, "busy");
	mkdirSync(busy);
	const child = spawn(process.execPath, node(WAIT), {
		cwd: busy,
		env,
		stdio: ["ignore", "pipe", "inherit"],
		windowsHide: true,
	});
	children.add(child);
	await once(child.stdout, "data");
	nextRun(env);
	assert.equal(read(join(root, MARKER)), stamp(NAME));
	assert.equal(read(`${root}.lock`), stamp(NAME));
	await end(child);
	nextRun(env);
	assert.deepEqual(readdirSync(temp).sort(), KEPT);
});

test("a symlinked lock file or marker is not trusted", posix, () => {
	for (const linked of ["lock", "marker"]) {
		const { temp, env } = scratch();
		const root = plant(temp, linked === "lock" ? {} : { marker: null });
		const real = join(mkdtempSync(join(tmpdir(), "pl-target-")), "stamp");
		writeFileSync(real, stamp(NAME));
		const path = linked === "lock" ? `${root}.lock` : join(root, MARKER);
		rmSync(path, { force: true });
		symlinkSync(real, path);
		nextRun(env);
		assert.equal(read(join(root, "data.txt")), "mine", linked);
	}
});

test("an owner's removal does not follow a link put in its root's place", () => {
	const { temp, env } = scratch();
	const target = mkdtempSync(join(tmpdir(), "pl-target-"));
	writeFileSync(join(target, "data.txt"), "mine");
	const run = spawnSync(
		process.execPath,
		node(
			`import { renameSync, symlinkSync } from "node:fs"; import { createRunRoot } from ${LIB};
			const run = createRunRoot(); renameSync(run.root, run.root + "-moved");
			symlinkSync(${JSON.stringify(target)}, run.root, "junction"); run.remove();`,
		),
		{ env, encoding: "utf8", windowsHide: true },
	);
	assert.equal(run.status, 0, run.stderr);
	assert.equal(read(join(target, "data.txt")), "mine");
	assert.equal(rootsIn(temp).length, 1);
});

for (const [what, left] of [
	["a lock file whose root is gone", false],
	["an emptied root", true],
]) {
	test(`${what} is cleared`, () => {
		const { temp, env } = scratch();
		if (left) mkdirSync(join(temp, NAME));
		writeFileSync(join(temp, `${NAME}.lock`), stamp(NAME));
		nextRun(env);
		assert.deepEqual(readdirSync(temp).sort(), KEPT);
	});
}
