// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import "../lib/test-temp.mjs";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import {
	browserDriver,
	health,
	sampleSockets,
	Unobserved,
	until,
} from "./journey.mjs";
import {
	checkboxesOf,
	lastPassEnd,
	lsofSamplerScript,
	processEnded,
	windowsSamplerScript,
} from "./lib.mjs";
import { killUnder } from "./unix.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const dirs = [];
const tempDir = () => {
	const dir = mkdtempSync(join(tmpdir(), "pl-observers-"));
	dirs.push(dir);
	return dir;
};
after(() => {
	for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

async function waitFor(what, check, ms = 15_000) {
	const deadline = Date.now() + ms;
	while (!check()) {
		if (Date.now() > deadline) throw new Error(`test setup timed out: ${what}`);
		await sleep(50);
	}
}

const kill = (child) => child.kill();

// --- until and Unobserved

test("until resolves with the probe's first truthy value after Unobserved throws", async () => {
	let calls = 0;
	const value = await until("ready", 5_000, () => {
		calls += 1;
		if (calls < 3) throw new Unobserved(`not yet ${calls}`);
		return { ready: calls };
	});
	assert.deepEqual(value, { ready: 3 });
	assert.equal(calls, 3);
});

test("until rejects after its deadline with the seconds, what it waited for and the last Unobserved message", async () => {
	let calls = 0;
	await assert.rejects(
		until("the page loads", 300, () => {
			calls += 1;
			throw new Unobserved(`no answer ${calls}`);
		}),
		(error) => {
			assert.match(error.message, /timed out after 0\.3s: the page loads/);
			assert.match(error.message, new RegExp(`no answer ${calls}\\b`));
			return true;
		},
	);
	assert.ok(calls > 1, `probe was retried, called ${calls} times`);
});

test("until rejects at once with any error that is not Unobserved", async () => {
	const boom = new TypeError("probe broke");
	let calls = 0;
	const started = Date.now();
	await assert.rejects(
		until("anything", 10_000, () => {
			calls += 1;
			throw boom;
		}),
		(error) => error === boom,
	);
	assert.equal(calls, 1);
	assert.ok(Date.now() - started < 2_000, "rejected before the deadline");
});

// --- browserDriver

const timedOut = {
	code: 1,
	stdout: "",
	out: "spawnSync agent-browser ETIMEDOUT",
};

test("a timed-out snapshot never passes a check that every checkbox is unchecked (it times out instead)", async () => {
	const calls = [];
	const run = (tool, args, opts) => {
		calls.push({ tool, args, opts });
		return timedOut;
	};
	const driver = browserDriver(run, "agent-browser", "s1");
	await assert.rejects(
		until("every checkbox is unchecked", 500, () =>
			checkboxesOf(driver.snap("-i")).every((b) => !b.checked),
		),
		/timed out after 0\.5s: every checkbox is unchecked/,
	);
	assert.equal(calls[0].tool, "agent-browser");
	assert.ok(
		calls[0].args.includes("-i"),
		`snapshot args ${JSON.stringify(calls[0].args)}`,
	);
});

test("snap returns stdout when the command exits 0", () => {
	const stdout = '- checkbox "Keep" [checked=true, ref=e1]\n';
	const driver = browserDriver(
		() => ({ code: 0, stdout, out: stdout }),
		"agent-browser",
		"s1",
	);
	assert.equal(driver.snap("-i"), stdout);
});

test("snap and url throw Unobserved when the command fails", () => {
	const driver = browserDriver(() => timedOut, "agent-browser", "s1");
	assert.throws(() => driver.snap("-i"), Unobserved);
	assert.throws(() => driver.url(), Unobserved);
});

test("url returns the last line of stdout when the command exits 0", () => {
	const stdout = "warming up\nhttp://127.0.0.1:6473/threads/abc\n";
	const driver = browserDriver(
		() => ({ code: 0, stdout, out: stdout }),
		"agent-browser",
		"s1",
	);
	assert.equal(driver.url(), "http://127.0.0.1:6473/threads/abc");
});

// --- health

async function listen(handler) {
	const server = createServer(handler);
	await new Promise((r) => server.listen(0, "127.0.0.1", r));
	return server;
}

test("health is true on a 200 from /health", async () => {
	const paths = [];
	const server = await listen((req, res) => {
		paths.push(req.url);
		res.writeHead(200).end("ok");
	});
	try {
		assert.equal(await health(server.address().port), true);
		assert.deepEqual(paths, ["/health"]);
	} finally {
		server.close();
	}
});

test("health is false when the connection is refused", async () => {
	const server = await listen(() => {});
	const { port } = server.address();
	await new Promise((r) => server.close(r));
	assert.equal(await health(port), false);
});

test("health is null on a status other than 200", async () => {
	const server = await listen((_req, res) => res.writeHead(503).end());
	try {
		assert.equal(await health(server.address().port), null);
	} finally {
		server.close();
	}
});

test("health is null when the server accepts but never answers within its deadline", {
	timeout: 20_000,
}, async () => {
	const held = [];
	const server = await listen((_req, res) => held.push(res));
	try {
		const started = Date.now();
		assert.equal(await health(server.address().port), null);
		assert.ok(Date.now() - started < 10_000, "gave up near its 5 s deadline");
	} finally {
		for (const res of held) res.destroy();
		server.close();
	}
});

// --- sampleSockets with a scripted sampler
// The sampler prints each phase's passes once, in order, then stays silent; the phase
// is the content of a file the test writes. EXIT ends the process.

const preLine =
	"node 1 u 23u IPv4 0x1 0t0 TCP 10.0.0.2:50000->104.16.1.34:443 (ESTABLISHED)";
const newLine =
	"node 1 u 24u IPv4 0x1 0t0 TCP 10.0.0.2:50001->104.16.1.34:443 (ESTABLISHED)";
// Open only before the mark: a second local port to the same remote, another
// off-host remote and a loopback pair.
const preOnly = [
	"node 1 u 25u IPv4 0x1 0t0 TCP 10.0.0.2:50002->104.16.1.34:443 (ESTABLISHED)",
	"node 1 u 26u IPv4 0x1 0t0 TCP 10.0.0.2:50003->151.101.1.1:443 (ESTABLISHED)",
	"node 1 u 27u IPv4 0x1 0t0 TCP 127.0.0.1:50004->127.0.0.1:6473 (ESTABLISHED)",
].join("\n");
// Handled at creation, so a stop() that settles while the test still awaits is not unhandled.
const settled = (promise) =>
	promise.then(
		(value) => ({ value }),
		(error) => ({ error }),
	);
const sortedOf = (result) => ({
	...result,
	before: [...result.before].sort(),
	offHost: [...result.offHost].sort(),
});
const otherNewLine =
	"node 1 u 28u IPv4 0x1 0t0 TCP 10.0.0.2:50005->93.184.216.34:443 (ESTABLISHED)";
const oneFailedPass =
	"the connection sampler had 1 failed passes in the watched window: ";

// Completed pass lines the watcher has in hand, read from the file it samples into.
const passLines = (ctx) =>
	readFileSync(join(ctx.out, "import-connections.txt"), "utf8").match(
		/^(sample|failed)\r?\n/gm,
	) ?? [];
const passesReach = (ctx, count) =>
	waitFor(`${count} passes seen`, () => passLines(ctx).length >= count, 20_000);
const nextPass = (ctx) => passesReach(ctx, passLines(ctx).length + 1);

function scripted(phases) {
	const dir = tempDir();
	const code = `
const fs = require("node:fs"), path = require("node:path");
const dir = ${JSON.stringify(dir)}, phases = ${JSON.stringify(phases)};
let phase = "", queue = [];
setTimeout(() => process.exit(0), 60000);
setInterval(() => {
	let now = "pre";
	try { now = fs.readFileSync(path.join(dir, "phase"), "utf8").trim(); } catch {}
	if (now !== phase) { phase = now; queue = [...(phases[now] ?? [])]; }
	if (!queue.length) return;
	const pass = queue.shift();
	if (pass === "EXIT") process.exit(0);
	process.stdout.write(pass);
	if (!queue.length) fs.writeFileSync(path.join(dir, "printed-" + phase), "");
}, 100);
`;
	return {
		dir,
		opts: {
			file: process.execPath,
			args: ["-e", code],
			observes: "scripted sockets",
			kill,
		},
		phase: async (name) => {
			writeFileSync(join(dir, "phase"), name);
			if (phases[name]?.length) {
				await waitFor(`phase ${name} printed`, () =>
					existsSync(join(dir, `printed-${name}`)),
				);
			}
		},
	};
}

const ctxFor = () => ({ env: process.env, out: tempDir() });

test("sampleSockets stop resolves the off-host remotes open before the mark, deduplicated, those opened after it up to the pass stop() waits for, and the passes before stop()", {
	timeout: 30_000,
}, async () => {
	const s = scripted({
		pre: [`${preLine}\n${preOnly}\nsample\n`],
		watch: [`${preLine}\n${newLine}\nsample\n`, "sample\n"],
		after: [`${otherNewLine}\nsample\n`],
	});
	const ctx = ctxFor();
	const watcher = await sampleSockets(ctx, s.opts);
	watcher.mark();
	await s.phase("watch");
	await passesReach(ctx, 3);
	const stopped = settled(watcher.stop());
	await s.phase("after");
	const { value, error } = await stopped;
	assert.ifError(error);
	assert.deepEqual(sortedOf(value), {
		before: ["104.16.1.34:443", "151.101.1.1:443"],
		offHost: ["104.16.1.34:443", "93.184.216.34:443"],
		samples: 2,
	});
});

test("sampleSockets stop rejects when a pass after the mark failed, even with good passes after it", {
	timeout: 30_000,
}, async () => {
	const s = scripted({
		pre: [`${preLine}\nsample\n`],
		watch: ["failed\n", `${preLine}\nsample\n`],
		after: [`${preLine}\nsample\n`],
	});
	const ctx = ctxFor();
	const watcher = await sampleSockets(ctx, s.opts);
	watcher.mark();
	await s.phase("watch");
	await passesReach(ctx, 3);
	const rejected = settled(
		assert.rejects(watcher.stop(), { message: oneFailedPass }),
	);
	await s.phase("after");
	assert.ifError((await rejected).error);
});

test("sampleSockets stop resolves when the only failed pass came before the mark", {
	timeout: 30_000,
}, async () => {
	const s = scripted({
		pre: ["failed\n", `${preLine}\n${preOnly}\nsample\n`],
		watch: [`${preLine}\nsample\n`],
		after: [`${preLine}\nsample\n`],
	});
	const ctx = ctxFor();
	const watcher = await sampleSockets(ctx, s.opts);
	watcher.mark();
	await s.phase("watch");
	await passesReach(ctx, 3);
	const stopped = settled(watcher.stop());
	await s.phase("after");
	const { value, error } = await stopped;
	assert.ifError(error);
	assert.deepEqual(sortedOf(value), {
		before: ["104.16.1.34:443", "151.101.1.1:443"],
		offHost: [],
		samples: 1,
	});
});

test("sampleSockets stop rejects as having no sample when no pass completed between the mark and the stop call, though one completes while it waits", {
	timeout: 30_000,
}, async () => {
	const s = scripted({
		pre: [`${preLine}\nsample\n`],
		after: [`${preLine}\nsample\n`],
	});
	const watcher = await sampleSockets(ctxFor(), s.opts);
	watcher.mark();
	const rejected = settled(
		assert.rejects(watcher.stop(), /completed no sample/),
	);
	await s.phase("after");
	assert.ifError((await rejected).error);
});

test("sampleSockets stop resolves when a pass failed after the last good one but before the mark", {
	timeout: 30_000,
}, async () => {
	const s = scripted({
		pre: [`${preLine}\nsample\n`, "failed\n"],
		watch: [`${preLine}\nsample\n`],
		after: [`${preLine}\nsample\n`],
	});
	const ctx = ctxFor();
	const watcher = await sampleSockets(ctx, s.opts);
	await passesReach(ctx, 2);
	watcher.mark();
	await s.phase("watch");
	await passesReach(ctx, 3);
	const stopped = settled(watcher.stop());
	await s.phase("after");
	const { value, error } = await stopped;
	assert.ifError(error);
	assert.deepEqual(value, {
		before: ["104.16.1.34:443"],
		offHost: [],
		samples: 1,
	});
});

test("sampleSockets stop rejects when the sampler process has ended", {
	timeout: 30_000,
}, async () => {
	const s = scripted({
		pre: [`${preLine}\nsample\n`],
		watch: [`${preLine}\nsample\n`, "EXIT"],
	});
	const watcher = await sampleSockets(ctxFor(), s.opts);
	watcher.mark();
	writeFileSync(join(s.dir, "phase"), "watch");
	await sleep(1_500);
	await assert.rejects(watcher.stop(), {
		message: "the connection sampler ended early: ",
	});
});

test("sampleSockets stop rejects when no pass ends after stop was called", {
	timeout: 40_000,
}, async () => {
	const s = scripted({
		pre: [`${preLine}\nsample\n`],
		watch: [`${preLine}\nsample\n`],
	});
	const ctx = ctxFor();
	const watcher = await sampleSockets(ctx, s.opts);
	watcher.mark();
	await s.phase("watch");
	await passesReach(ctx, 2);
	await assert.rejects(watcher.stop(), {
		message: "the connection sampler stalled: ",
	});
});

// --- the real sampler scripts, with the OS query faked

function gitBash() {
	if (process.platform !== "win32") return "bash";
	const exec = spawnSync("git", ["--exec-path"], { encoding: "utf8" });
	if (exec.status !== 0) return null;
	// <Git>/mingw64/libexec/git-core -> <Git>/bin/bash.exe
	const bash = join(
		dirname(dirname(dirname(exec.stdout.trim()))),
		"bin",
		"bash.exe",
	);
	return existsSync(bash) ? bash : null;
}
const bash = gitBash();
const noBash = bash
	? false
	: "Git Bash not found (git --exec-path gave no bin/bash.exe)";

const lsofEstablished =
	"node 1 u 23u IPv4 0x1 0t0 TCP 127.0.0.1:6473->127.0.0.1:50000 (ESTABLISHED)";

function lsofSampler(flag) {
	const fake = `lsof() { if [ -e '${flag.replaceAll("\\", "/")}' ]; then echo 'lsof: status error' >&2; return 1; fi; echo '${lsofEstablished}'; }`;
	return {
		file: bash,
		args: ["-c", `${fake}; ${lsofSamplerScript(1)}`],
		observes: "lsof",
		kill,
	};
}

test("the lsof sampler's stop rejects when lsof fails on every pass after the mark", {
	skip: noBash,
	timeout: 40_000,
}, async () => {
	const flag = join(tempDir(), "lsof-fails");
	const ctx = ctxFor();
	const watcher = await sampleSockets(ctx, lsofSampler(flag));
	watcher.mark();
	writeFileSync(flag, "");
	await waitFor(
		"a failed pass was printed",
		() => passLines(ctx).some((line) => line.startsWith("failed")),
		20_000,
	);
	// How many passes fail before stop() ends depends on timing; none may be 0.
	await assert.rejects(watcher.stop(), {
		message:
			/^the connection sampler had [1-9]\d* failed passes in the watched window: (lsof: status error\r?\n)+$/,
	});
});

test("the lsof sampler's stop resolves with passes and no off-host remote when lsof succeeds throughout", {
	skip: noBash,
	timeout: 40_000,
}, async () => {
	const flag = join(tempDir(), "never-created");
	const ctx = ctxFor();
	const watcher = await sampleSockets(ctx, lsofSampler(flag));
	watcher.mark();
	await nextPass(ctx);
	const result = await watcher.stop();
	assert.deepEqual(result.before, []);
	assert.deepEqual(result.offHost, []);
	assert.ok(result.samples > 0, `samples ${result.samples}`);
});

function powershell() {
	for (const file of ["pwsh", "powershell.exe"]) {
		const probe = spawnSync(file, [
			"-NoProfile",
			"-NonInteractive",
			"-Command",
			"exit 0",
		]);
		if (probe.status === 0) return file;
	}
	return null;
}
const ps = powershell();
const noPs = ps ? false : "neither pwsh nor powershell.exe runs here";

function windowsSampler(flag) {
	const path = flag.replaceAll("'", "''");
	const fake = `function Get-NetTCPConnection {
	[CmdletBinding()] param($State, $LocalPort, $OwningProcess)
	if ($State -eq 'Listen') { return [pscustomobject]@{ OwningProcess = 4242 } }
	if (Test-Path -LiteralPath '${path}') { Remove-Item -LiteralPath '${path}'; throw 'connection query failed' }
	[pscustomobject]@{ State = 'Established'; LocalAddress = '127.0.0.1'; LocalPort = 6473; RemoteAddress = '127.0.0.1'; RemotePort = 50000 }
}
`;
	return {
		file: ps,
		args: [
			"-NoProfile",
			"-NonInteractive",
			"-Command",
			`${fake}${windowsSamplerScript(6473)}`,
		],
		observes: "Get-NetTCPConnection",
		kill,
	};
}

test("the Windows sampler's stop rejects when one pass after the mark failed between good passes", {
	skip: noPs,
	timeout: 60_000,
}, async () => {
	const flag = join(tempDir(), "fail-once");
	const ctx = ctxFor();
	const watcher = await sampleSockets(ctx, windowsSampler(flag));
	watcher.mark();
	await nextPass(ctx);
	writeFileSync(flag, "");
	await waitFor(
		"the failed pass was printed",
		() => passLines(ctx).some((line) => line.startsWith("failed")),
		20_000,
	);
	await nextPass(ctx);
	await assert.rejects(watcher.stop(), (error) => {
		assert.equal(error.message.slice(0, oneFailedPass.length), oneFailedPass);
		return true;
	});
});

test("the Windows sampler's stop resolves with passes and no off-host remote when every pass works", {
	skip: noPs,
	timeout: 60_000,
}, async () => {
	const ctx = ctxFor();
	const watcher = await sampleSockets(
		ctx,
		windowsSampler(join(tempDir(), "never-created")),
	);
	watcher.mark();
	await nextPass(ctx);
	const result = await watcher.stop();
	assert.deepEqual(result.offHost, []);
	assert.ok(result.samples > 0, `samples ${result.samples}`);
});

// --- lastPassEnd and processEnded

test("lastPassEnd returns the index just past the last complete pass line, sample or failed, LF or CRLF", () => {
	const lf = "a:1->b:2\nsample\nc:3->d:4\nsample\nx:5->y:6\n";
	assert.equal(lastPassEnd(lf), lf.indexOf("x:5"));
	const crlf = "a:1->b:2\r\nsample\r\nx:5->y:6\r\n";
	assert.equal(lastPassEnd(crlf), crlf.indexOf("x:5"));
	const failedLast = "a:1->b:2\nsample\nfailed\nx:5->y:6\n";
	assert.equal(lastPassEnd(failedLast), failedLast.indexOf("x:5"));
	const failedOnly = "a:1->b:2\r\nfailed\r\n";
	assert.equal(lastPassEnd(failedOnly), failedOnly.length);
});

test("lastPassEnd ignores a trailing sample or failed without its newline", () => {
	const afterSample = "a:1->b:2\nsample\nc:3->d:4\nsample";
	assert.equal(lastPassEnd(afterSample), afterSample.indexOf("c:3"));
	const afterFailed = "a:1->b:2\nsample\nc:3->d:4\nfailed";
	assert.equal(lastPassEnd(afterFailed), afterFailed.indexOf("c:3"));
});

test("lastPassEnd is 0 when no pass line is complete", () => {
	assert.equal(lastPassEnd(""), 0);
	assert.equal(lastPassEnd("a:1->b:2\nsample"), 0);
	assert.equal(lastPassEnd("a:1->b:2\nfailed"), 0);
});

test("processEnded is true for an exit code or a signal and false while both are null", () => {
	assert.equal(processEnded({ exitCode: null, signalCode: "SIGKILL" }), true);
	assert.equal(processEnded({ exitCode: 0, signalCode: null }), true);
	assert.equal(processEnded({ exitCode: 1, signalCode: null }), true);
	assert.equal(processEnded({ exitCode: null, signalCode: null }), false);
});

test("processEnded is false for a running child and true once a signal kills it, with exitCode null and signalCode set", {
	timeout: 20_000,
}, async () => {
	const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], {
		stdio: "ignore",
	});
	await once(child, "spawn");
	assert.equal(processEnded(child), false);
	const exited = once(child, "exit");
	child.kill("SIGTERM");
	await exited;
	assert.equal(child.exitCode, null);
	assert.equal(child.signalCode, "SIGTERM");
	assert.equal(processEnded(child), true);
});

// --- killUnder

function fakeRun(pgrepCodes) {
	const calls = [];
	let asks = 0;
	return {
		calls,
		run: (tool, args) => {
			calls.push([tool, ...args]);
			if (tool === "pkill") return { code: 0 };
			const code = pgrepCodes[Math.min(asks, pgrepCodes.length - 1)];
			asks += 1;
			return { code };
		},
	};
}

test("killUnder resolves once pgrep answers 1", {
	timeout: 20_000,
}, async () => {
	const fake = fakeRun([0, 1]);
	await killUnder({ run: fake.run }, "/tmp/pl-x");
	assert.ok(
		fake.calls.some(
			([tool, ...args]) =>
				tool === "pkill" && args.join(" ").includes("/tmp/pl-x"),
		),
		JSON.stringify(fake.calls),
	);
	assert.equal(fake.calls.at(-1)[0], "pgrep");
});

for (const code of [2, 3, null]) {
	test(`killUnder rejects when pgrep only ever answers ${code}, a failed query`, {
		timeout: 30_000,
	}, async () => {
		const fake = fakeRun([code]);
		await assert.rejects(killUnder({ run: fake.run }, "/tmp/pl-x"), Error);
	});
}

test("killUnder rejects after pkill -9 when pgrep keeps answering 0", {
	timeout: 30_000,
}, async () => {
	const fake = fakeRun([0]);
	await assert.rejects(killUnder({ run: fake.run }, "/tmp/pl-x"), Error);
	assert.ok(
		fake.calls.some(
			([tool, ...args]) => tool === "pkill" && args.includes("-9"),
		),
		JSON.stringify(fake.calls),
	);
});
