// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import "../lib/test-temp.mjs";
import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { readyTail, simClientEnv, simDevEnv } from "./lib.mjs";

const API = /API running on/;
const ESC = String.fromCharCode(27);

test("a ready line followed by more than the kept tail in the same chunk still counts as ready", () => {
	const after = "x".repeat(500);
	const chunk = `INFO: PrismaLens API running on http://127.0.0.1:3001\n${after}`;
	const r = readyTail("", chunk, API);
	assert.equal(r.ready, true);
	assert.equal(r.tail, after.slice(-400));
});

test("a ready line split across two chunks counts as ready on the second", () => {
	const first = readyTail("", "INFO: PrismaLens API run", API);
	assert.equal(first.ready, false);
	assert.equal(first.tail, "INFO: PrismaLens API run");
	const second = readyTail(first.tail, "ning on http://127.0.0.1:3001", API);
	assert.equal(second.ready, true);
});

test("colour codes inside the ready line are stripped before it is matched", () => {
	const r = readyTail(
		"",
		`  ${ESC}[32m➜${ESC}[39m  ${ESC}[1mLocal${ESC}[22m:   http://localhost:3000/`,
		/Local:/,
	);
	assert.equal(r.ready, true);
	assert.equal(r.tail, "  ➜  Local:   http://localhost:3000/");
});

test("output without the ready line is not ready and keeps only its last 400 characters", () => {
	const r = readyTail("a".repeat(300), "b".repeat(300), API);
	assert.equal(r.ready, false);
	assert.equal(r.tail, `${"a".repeat(100)}${"b".repeat(300)}`);
});

const SIM = join("sim-root", "run-1");
const PORTS = { api: "4101", ui: "4102", url: "http://127.0.0.1:4102" };

test("an exported PRISMALENS_HOME never reaches the sim's API and Vite, and the input env is left untouched", () => {
	const env = { PRISMALENS_HOME: join("operator", "home"), KEEP: "1" };
	const out = simDevEnv(env, SIM, PORTS);
	assert.equal(out.PRISMALENS_HOME, join(SIM, "workspace"));
	assert.deepEqual(env, {
		PRISMALENS_HOME: join("operator", "home"),
		KEEP: "1",
	});
});

test("with PRISMALENS_HOME unset the sim's API and Vite get the sim's own workspace", () => {
	const out = simDevEnv({}, SIM, PORTS);
	assert.equal(out.PRISMALENS_HOME, join(SIM, "workspace"));
});

test("PRISMALENS_SIM_HOME is the sim's home, and the operator's PRISMALENS_HOME beside it is ignored", () => {
	const simHome = join("stack", "workspace");
	const env = {
		PRISMALENS_SIM_HOME: simHome,
		PRISMALENS_HOME: join("operator", "home"),
	};
	const out = simDevEnv(env, SIM, PORTS);
	assert.equal(out.PRISMALENS_HOME, simHome);
});

test("an empty PRISMALENS_SIM_HOME falls back to the sim's own workspace", () => {
	const out = simDevEnv({ PRISMALENS_SIM_HOME: "" }, SIM, PORTS);
	assert.equal(out.PRISMALENS_HOME, join(SIM, "workspace"));
});

test("the sim env carries the API port, UI port, frontend URL and an unset CORS origin falls back to the URL, with other keys passed through", () => {
	const out = simDevEnv({ OTHER_KEY: "kept" }, SIM, PORTS);
	assert.deepEqual(out, {
		OTHER_KEY: "kept",
		PRISMALENS_PORT: "4101",
		PRISMALENS_FRONTEND_PORT: "4102",
		PRISMALENS_FRONTEND_URL: "http://127.0.0.1:4102",
		PRISMALENS_CORS_ORIGIN: "http://127.0.0.1:4102",
		PRISMALENS_HOME: join(SIM, "workspace"),
		CODEX_HOME: join(SIM, "workspace", "codex"),
	});
});

test("a command run from source is sent to the sim's home and may open it, whatever the shell exported", () => {
	const workspace = join(SIM, "prefix", "workspace");
	const env = {
		PRISMALENS_HOME: join("operator", "home"),
		PRISMALENS_OPEN_INSTALLED_HOME: join("operator", "home"),
		KEEP: "1",
	};
	assert.deepEqual(
		{ ...env, ...simClientEnv(workspace) },
		{
			PRISMALENS_HOME: workspace,
			PRISMALENS_OPEN_INSTALLED_HOME: workspace,
			KEEP: "1",
		},
	);
});

test("an exported PRISMALENS_CORS_ORIGIN wins over the frontend URL", () => {
	const out = simDevEnv(
		{ PRISMALENS_CORS_ORIGIN: "http://example.test:9" },
		SIM,
		PORTS,
	);
	assert.equal(out.PRISMALENS_CORS_ORIGIN, "http://example.test:9");
});

test("CODEX_HOME is set to <PRISMALENS_HOME>/codex, overriding an inherited CODEX_HOME", () => {
	const inherited = join("operator", ".codex");
	const env = { CODEX_HOME: inherited };
	const outDefault = simDevEnv(env, SIM, PORTS);
	assert.equal(outDefault.CODEX_HOME, join(SIM, "workspace", "codex"));
	assert.equal(env.CODEX_HOME, inherited);

	const simHome = join("stack", "workspace");
	const outCustom = simDevEnv(
		{ PRISMALENS_SIM_HOME: simHome, CODEX_HOME: inherited },
		SIM,
		PORTS,
	);
	assert.equal(outCustom.CODEX_HOME, join(simHome, "codex"));
});
