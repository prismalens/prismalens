// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import "./lib/test-temp.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
	checkLocks,
	installLocked,
	installPluginDeps,
	LOCKS,
	lockName,
	lockProblems,
	PIN_SOAK_DAYS,
	PYTHON_PIN_CONSTRAINTS,
	PYTHON_PINS,
	pluginDepsManifest,
	readPins,
	resolvedAsOf,
} from "./agent-locks.mjs";
import { agentPins, pinFile } from "./agent-pins.mjs";

const REPO = join(import.meta.dirname, "..");
const SCRIPT = join(import.meta.dirname, "agent-locks.mjs");

/** A checkout holding the real pins and locks, to move a pin in. */
function fixtureRoot() {
	const root = mkdtempSync(join(tmpdir(), "pl-locks-fixture-"));
	mkdirSync(join(root, "scripts"), { recursive: true });
	for (const { agent } of agentPins())
		cpSync(join(REPO, pinFile(agent)), join(root, pinFile(agent)));
	cpSync(LOCKS, join(root, "scripts/agent-locks"), { recursive: true });
	return root;
}

const movePin = (root, pin, version) => {
	const { agent } = agentPins(root).find((p) => p.cli.package === pin);
	const file = join(root, pinFile(agent));
	const json = JSON.parse(readFileSync(file, "utf8"));
	json.cli.version = version;
	writeFileSync(file, JSON.stringify(json));
};

const checkCli = (root, script = SCRIPT) =>
	spawnSync(process.execPath, [script, "check", "--root", root], {
		encoding: "utf8",
	});

test("every agent pin.json has a lock at its version", () => {
	assert.deepEqual(checkLocks(readPins()), []);
});

test("a moved pin with its lock untouched fails the check, naming the stale entry", () => {
	const root = fixtureRoot();
	try {
		const pin = "@openai/codex";
		const before = readPins()[pin];
		movePin(root, pin, "99.0.0");
		const result = checkCli(root);
		assert.equal(result.status, 1);
		assert.equal(
			result.stderr,
			[
				`agent-locks/codex: package.json wants ${pin}@${before}, the pin is 99.0.0`,
				`agent-locks/codex: package-lock.json asks for ${pin}@${before}, the pin is 99.0.0`,
				`agent-locks/codex: package-lock.json resolves ${pin} to ${before}, the pin is 99.0.0`,
				"Run `node scripts/agent-locks.mjs regen` and commit scripts/agent-locks.",
				"",
			].join("\n"),
		);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("the check passes on a fixture whose pins did not move", () => {
	const root = fixtureRoot();
	try {
		const result = checkCli(root);
		assert.equal(result.status, 0);
		assert.equal(
			result.stdout,
			`agent-locks: ${Object.keys(readPins()).length} locks at their pins\n`,
		);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("a moved Python pin fails the check on its requirements.lock", () => {
	const root = fixtureRoot();
	try {
		for (const file of [
			"agent-locks.mjs",
			"agent-pins.mjs",
			"lib/write-json.mjs",
		]) {
			cpSync(join(REPO, "scripts", file), join(root, "scripts", file));
		}
		const file = join(root, pinFile("fixture-python"));
		mkdirSync(join(file, ".."), { recursive: true });
		writeFileSync(
			file,
			JSON.stringify({
				cli: { package: "fixture-python", version: "1.0.0", channel: "pypi" },
				with: ["fixture-extra"],
			}),
		);
		const lock = join(root, "scripts/agent-locks/fixture-python");
		mkdirSync(lock);
		writeFileSync(join(lock, "requirements.lock"), "fixture-python==1.0.0\n");
		movePin(root, "fixture-python", "99.0.0");
		const result = checkCli(root, join(root, "scripts/agent-locks.mjs"));
		assert.equal(result.status, 1);
		assert.equal(
			result.stderr,
			"agent-locks/fixture-python: requirements.lock has fixture-python==1.0.0, the pin is 99.0.0\n" +
				"Run `node scripts/agent-locks.mjs regen` and commit scripts/agent-locks.\n",
		);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("a pin with no lock folder, and a lock folder with no pin, are both stale", () => {
	const root = fixtureRoot();
	try {
		rmSync(join(root, "scripts/agent-locks/opencode-ai"), { recursive: true });
		mkdirSync(join(root, "scripts/agent-locks/retired-agent"));
		const result = checkCli(root);
		assert.equal(result.status, 1);
		assert.match(result.stderr, /^agent-locks\/opencode-ai: no lock folder$/m);
		assert.match(
			result.stderr,
			/^agent-locks\/retired-agent: has no agent pin\.json$/m,
		);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("a lock folder missing its files names each one", (t) => {
	PYTHON_PINS["fixture-python"] = [];
	t.after(() => delete PYTHON_PINS["fixture-python"]);
	assert.deepEqual(lockProblems("opencode-ai", "1.0.0", {}), [
		"package.json is missing",
		"package-lock.json is missing",
		"plugin-deps/package.json is missing",
		"plugin-deps/package-lock.json is missing",
	]);
	assert.deepEqual(lockProblems("fixture-python", "0.1.0", {}), [
		"requirements.lock is missing",
	]);
});

test("a Python lock matches the whole pinned name", (t) => {
	PYTHON_PINS["fixture-python"] = [];
	t.after(() => delete PYTHON_PINS["fixture-python"]);
	assert.deepEqual(
		lockProblems("fixture-python", "0.1.0", {
			"requirements.lock": "not-fixture-python==0.1.0 \\\n",
		}),
		["requirements.lock has fixture-python==nothing, the pin is 0.1.0"],
	);
});

test("lock folders are named for the package without its scope", () => {
	assert.equal(lockName("@anthropic-ai/claude-code"), "claude-code");
	assert.equal(lockName("opencode-ai"), "opencode-ai");
});

test("a lock resolves its dependencies as of the pin's release plus the soak (#1085)", () => {
	assert.equal(PIN_SOAK_DAYS, 3);
	assert.equal(
		resolvedAsOf("2026-10-23T17:05:35.357726Z"),
		"2026-10-26T17:05:35.357Z",
	);
});

test("installing a pin whose lock is stale throws instead of installing the old version", () => {
	const into = mkdtempSync(join(tmpdir(), "pl-locks-into-"));
	const locked = readPins()["opencode-ai"];
	try {
		assert.throws(
			() =>
				installLocked("opencode-ai", into, LOCKS, { "opencode-ai": "99.0.0" }),
			{
				message: [
					`agent-locks/opencode-ai: package.json wants opencode-ai@${locked}, the pin is 99.0.0`,
					`agent-locks/opencode-ai: package-lock.json asks for opencode-ai@${locked}, the pin is 99.0.0`,
					`agent-locks/opencode-ai: package-lock.json resolves opencode-ai to ${locked}, the pin is 99.0.0`,
					`agent-locks/opencode-ai: plugin-deps/package.json wants @opencode-ai/plugin@${locked}, the pin is 99.0.0`,
					`agent-locks/opencode-ai: plugin-deps/package-lock.json asks for @opencode-ai/plugin@${locked}, the pin is 99.0.0`,
					`agent-locks/opencode-ai: plugin-deps/package-lock.json resolves @opencode-ai/plugin to ${locked}, the pin is 99.0.0`,
				].join("; "),
			},
		);
	} finally {
		rmSync(into, { recursive: true, force: true });
	}
});

test("no built-in agent needs a Python lock", () => {
	assert.deepEqual(
		agentPins().filter((p) => p.cli.channel === "pypi"),
		[],
	);
	assert.deepEqual(PYTHON_PINS, {});
});

test("every pinned install in a workflow comes from its lock, never from the registry", () => {
	for (const file of ["proofs.yml", "nightly.yml", "agent-bump.yml"]) {
		const text = readFileSync(join(REPO, ".github/workflows", file), "utf8");
		assert.match(text, /node scripts\/agent-locks\.mjs install /);
		assert.doesNotMatch(text, /--before|--exclude-newer|uv tool install/);
		assert.doesNotMatch(text, /npm install -g "(\$PIN|opencode-ai)@/);
	}
});

test("no pin declares a constraint, and each Python lock's requirements are exactly its pin and its with packages", () => {
	assert.deepEqual(PYTHON_PIN_CONSTRAINTS, {});
	for (const [pin, withPackages] of Object.entries(PYTHON_PINS)) {
		const { cli } = agentPins().find((p) => p.cli.package === pin);
		assert.deepEqual(
			readFileSync(join(LOCKS, lockName(pin), "requirements.in"), "utf8")
				.trimEnd()
				.split("\n"),
			[`${pin}==${cli.version}`, ...withPackages],
		);
	}
});

test("a plugin-deps lock resolving the plugin to another version than the pin is stale", () => {
	const dir = join(LOCKS, "opencode-ai");
	const read = (name) => readFileSync(join(dir, name), "utf8");
	const version = readPins()["opencode-ai"];
	const lock = JSON.parse(read("plugin-deps/package-lock.json"));
	lock.packages["node_modules/@opencode-ai/plugin"].version = "1.0.0";
	assert.deepEqual(
		lockProblems("opencode-ai", version, {
			"package.json": read("package.json"),
			"package-lock.json": read("package-lock.json"),
			"plugin-deps/package.json": read("plugin-deps/package.json"),
			"plugin-deps/package-lock.json": JSON.stringify(lock),
		}),
		[
			`plugin-deps/package-lock.json resolves @opencode-ai/plugin to 1.0.0, the pin is ${version}`,
		],
	);
});

test("the plugin-deps manifest asks for each declared plugin dep at the pin's version", () => {
	const version = readPins()["opencode-ai"];
	assert.deepEqual(pluginDepsManifest("opencode-ai", version), {
		dependencies: { "@opencode-ai/plugin": version },
	});
	assert.deepEqual(pluginDepsManifest("@anthropic-ai/claude-code", "2.0.0"), {
		dependencies: {},
	});
});

test("installing plugin deps for a pin that declares none throws and writes nothing", () => {
	const into = join(tmpdir(), `pl-plugin-deps-${process.pid}-${Date.now()}`);
	assert.throws(() => installPluginDeps("@anthropic-ai/claude-code", into), {
		message: "@anthropic-ai/claude-code declares no pluginDeps",
	});
	assert.equal(existsSync(into), false);
});
