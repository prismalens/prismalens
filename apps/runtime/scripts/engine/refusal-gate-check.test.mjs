// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Contract for the Part A refusal-gate sequence that packed-smoke.sh and
// cross-os-app-boot.mjs both call (#551). Extracting the sequence stops the two
// copies drifting; this stops the one remaining copy drifting silently.

import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import { assertRefusalGate } from "./refusal-gate-check.mjs";

const DEVICE = {
	cookie: "prismalens.device.synthetic=abc",
	"x-prismalens-device-key": "synthetic-key",
};

beforeEach((t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const tick = setImmediate(() => t.mock.timers.runAll());
	t.after(() => clearImmediate(tick));
});

const VERDICT = {
	runnable: false,
	failure: "no-harness",
	reason: "no agent binary on PATH",
};

const REFUSAL_412 = JSON.stringify({
	code: "PRECONDITION_FAILED",
	data: { failure: VERDICT.failure, reason: VERDICT.reason },
});

const response = (status, body) => ({
	ok: status >= 200 && status < 300,
	status,
	text: async () => body,
});

/**
 * Drives the sequence against a stub server and records every reporter call.
 *
 * @param {object} [opts]
 * @param {string} [opts.refusalBody] Body for POST /api/threads.
 * @param {number} [opts.refusalStatus]
 * @param {Record<string, string> | null} [opts.device]
 * @param {object} [opts.verdict] What resolveExpected() returns.
 * @param {string} [opts.log] Boot-log contents the fork gate reads.
 */
async function run(opts = {}) {
	const events = [];
	const requests = [];
	let resolveExpectedCalls = 0;
	let sampleCalls = 0;

	const result = await assertRefusalGate({
		json: async (path, init) => {
			requests.push({ path, method: init.method, body: JSON.parse(init.body) });
			return response(
				opts.refusalStatus ?? 412,
				opts.refusalBody ?? REFUSAL_412,
			);
		},
		device: opts.device === undefined ? DEVICE : opts.device,
		resolveExpected: async () => {
			resolveExpectedCalls++;
			return opts.verdict ?? VERDICT;
		},
		readLog: () => opts.log ?? "",
		getLogOffset: () => 4096,
		ok: (name, detail = "") => events.push({ level: "ok", name, detail }),
		bad: (name, detail) => events.push({ level: "bad", name, detail }),
		prompt: "unit probe",
		sample: () => {
			sampleCalls++;
		},
	});

	return {
		events,
		requests,
		resolveExpectedCalls,
		sampleCalls,
		...result,
		failures: events.filter((e) => e.level === "bad"),
		names: events.map((e) => `${e.level}:${e.name}`),
	};
}

test("a correct 412 with no forked child is the only all-green path", async () => {
	const r = await run();
	assert.deepEqual(r.names, [
		"ok:unrunnable thread refused",
		"ok:no child forked on unrunnable thread",
	]);
	assert.equal(r.partBLogOffset, 4096);
	assert.deepEqual(r.requests, [
		{
			path: "/api/threads",
			method: "POST",
			body: { text: "unit probe", subject: { kind: "none" } },
		},
	]);
});

// Issue #551 item 1. cross-os-app-boot.mjs asserted only that `failure` and
// `reason` were TRUTHY, so a server refusing for an entirely different reason
// passed the gate. The shared sequence compares them to the locally computed
// verdict, so a wrong-reason refusal is a failure.
test("a 412 refusing for the WRONG reason fails", async () => {
	const r = await run({
		refusalBody: JSON.stringify({
			code: "PRECONDITION_FAILED",
			data: { failure: "some-other-failure", reason: "some other reason" },
		}),
	});
	assert.deepEqual(r.names, ["bad:POST /api/threads refusal"]);
});

test("a non-412 response fails rather than being read as a refusal", async () => {
	const r = await run({ refusalStatus: 200, refusalBody: "{}" });
	assert.deepEqual(r.names, ["bad:POST /api/threads refusal"]);
});

test("a 412 whose body is not JSON fails instead of throwing", async () => {
	const r = await run({ refusalBody: "<html>gateway error</html>" });
	assert.deepEqual(r.names, ["bad:POST /api/threads refusal"]);
});

// Issue #551 item 2. The fork-log check used to run unconditionally after the
// precondition chain, so a machine that never refused anything was told an
// "thread child forked despite 412 refusal". It now runs only inside the
// branch where a refusal was confirmed.
test("a runnable machine reports the precondition, never the fork gate", async () => {
	const r = await run({
		verdict: { runnable: true },
		log: '{"context":"ThreadProcessor","msg":"starting"}',
	});
	assert.deepEqual(r.names, ["bad:clean-machine refusal"]);
	assert.match(r.failures[0].detail, /machine is runnable/);
});

test("a confirmed refusal that still forked a child fails the fork gate", async () => {
	const r = await run({
		log: '{"context":"ThreadProcessor","msg":"starting"}',
	});
	assert.deepEqual(r.names, [
		"ok:unrunnable thread refused",
		"bad:refusal fork gate",
	]);
});

test("the error-path-only LiveThreadRun context also trips the fork gate", async () => {
	const r = await run({ log: '{"context":"LiveThreadRun","err":"boom"}' });
	assert.equal(r.names.at(-1), "bad:refusal fork gate");
});

test("no session short-circuits before any request", async () => {
	const r = await run({ device: null });
	assert.deepEqual(r.names, ["bad:refusal"]);
	assert.deepEqual(r.requests, []);
	assert.equal(r.partBLogOffset, 0);
	assert.equal(r.resolveExpectedCalls, 0);
});

test("sample() is invoked before every log read", async () => {
	const r = await run();
	assert.equal(r.sampleCalls, 2);
});

test("sample is optional — omitting it does not throw", async () => {
	const events = [];
	await assertRefusalGate({
		json: async () => response(412, REFUSAL_412),
		device: DEVICE,
		resolveExpected: async () => VERDICT,
		readLog: () => "",
		getLogOffset: () => 0,
		ok: (name) => events.push(name),
		bad: (name, detail) => events.push(`FAIL ${name} ${detail}`),
		prompt: "unit probe",
	});
	assert.deepEqual(events, [
		"unrunnable thread refused",
		"no child forked on unrunnable thread",
	]);
});
