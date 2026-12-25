// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Tests the agent SDK checks in scripts/lib/node-modules-tree.mjs (#1269).

import "./test-temp.mjs";
import assert from "node:assert/strict";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { test } from "node:test";
import {
	agentSdkProblems,
	nativeCopies,
	prune,
	pruneStandaloneRxjs,
	sdkLoadError,
} from "./node-modules-tree.mjs";

const SDK = "@anthropic-ai/claude-agent-sdk";

function writePackage(dir, manifest, files = {}) {
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "package.json"), JSON.stringify(manifest));
	for (const [name, body] of Object.entries(files))
		writeFileSync(join(dir, name), body);
}

/** An installed app: its manifest names the SDK, engine sits under node_modules/@prismalens. */
function installedApp({ sdkSource }) {
	const app = mkdtempSync(join(tmpdir(), "node-modules-tree-test-"));
	writePackage(app, { name: "prismalens", dependencies: { [SDK]: "0.3.328" } });
	writePackage(join(app, "node_modules", "@prismalens", "engine"), {
		name: "@prismalens/engine",
		type: "module",
	});
	if (sdkSource !== undefined)
		writePackage(
			join(app, "node_modules", ...SDK.split("/")),
			{ name: SDK, type: "module", exports: { ".": { default: "./sdk.mjs" } } },
			{ "sdk.mjs": sdkSource },
		);
	return app;
}

test("nativeCopies finds an agent native copy npm nested under another package", () => {
	const app = installedApp({ sdkSource: "export function query() {}" });
	try {
		writePackage(
			join(
				app,
				"node_modules",
				"some-dep",
				"node_modules",
				"@anthropic-ai",
				"claude-agent-sdk-linux-x64",
			),
			{ name: "@anthropic-ai/claude-agent-sdk-linux-x64" },
		);
		writePackage(join(app, "node_modules", "@openai", "codex-win32-x64"), {
			name: "@openai/codex-win32-x64",
		});
		assert.deepEqual(nativeCopies(app).sort(), [
			"node_modules/@openai/codex-win32-x64",
			"node_modules/some-dep/node_modules/@anthropic-ai/claude-agent-sdk-linux-x64",
		]);
	} finally {
		rmSync(app, { recursive: true, force: true });
	}
});

test("agentSdkProblems reports a native copy and an SDK the probe cannot load", () => {
	const app = installedApp({ sdkSource: undefined });
	try {
		writePackage(
			join(
				app,
				"node_modules",
				"@anthropic-ai",
				"claude-agent-sdk-darwin-arm64",
			),
			{ name: "@anthropic-ai/claude-agent-sdk-darwin-arm64" },
		);
		const problems = agentSdkProblems(app);
		assert.equal(problems.length, 2);
		assert.equal(
			problems[0],
			"npm installed a native agent copy: node_modules/@anthropic-ai/claude-agent-sdk-darwin-arm64",
		);
		assert.match(
			problems[1],
			/^@anthropic-ai\/claude-agent-sdk fails its probe: Cannot find module '@anthropic-ai\/claude-agent-sdk'/,
		);
	} finally {
		rmSync(app, { recursive: true, force: true });
	}
});

test("agentSdkProblems skips the load check for an app that does not ship the SDK", () => {
	const app = mkdtempSync(join(tmpdir(), "node-modules-tree-test-"));
	try {
		writePackage(app, { name: "prismalens", dependencies: {} });
		assert.deepEqual(agentSdkProblems(app), []);
	} finally {
		rmSync(app, { recursive: true, force: true });
	}
});

test("sdkLoadError reports a probe killed on its timeout instead of passing it", () => {
	// An SDK whose import never settles keeps the probe alive until execFileSync kills it.
	const app = installedApp({
		sdkSource: "setInterval(() => {}, 1000); await new Promise(() => {});",
	});
	try {
		assert.match(
			sdkLoadError(app, { timeout: 1500 }),
			/^timed out after 1500 ms: .*ETIMEDOUT/,
		);
	} finally {
		rmSync(app, { recursive: true, force: true });
	}
});

test("prune drops a dependency's test files and keeps its code", () => {
	const root = mkdtempSync(join(tmpdir(), "node-modules-tree-test-"));
	const lib = join(root, "pino-pretty", "lib");
	writePackage(join(root, "pino-pretty"), { name: "pino-pretty" });
	writePackage(
		lib,
		{ name: "lib" },
		{
			"colors.js": "",
			"colors.test.js": "",
			"colors.spec.mjs": "",
			"tsconfig.spec.json": "",
			"latest.js": "",
		},
	);
	try {
		assert.equal(prune(root), 3);
		assert.equal(existsSync(join(lib, "colors.test.js")), false);
		assert.equal(existsSync(join(lib, "colors.spec.mjs")), false);
		assert.equal(existsSync(join(lib, "tsconfig.spec.json")), false);
		assert.equal(existsSync(join(lib, "colors.js")), true);
		assert.equal(existsSync(join(lib, "latest.js")), true);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

const RXJS_MANIFEST = {
	name: "rxjs",
	version: "7.8.2",
	main: "./dist/cjs/index.js",
	exports: {
		".": {
			node: "./dist/cjs/index.js",
			require: "./dist/cjs/index.js",
			es2015: "./dist/esm/index.js",
			default: "./dist/esm5/index.js",
		},
		"./package.json": "./package.json",
	},
};

const RXJS_FILES = {
	"LICENSE.txt": "Apache-2.0",
	NOTICE: "notice",
	"dist/cjs/index.js": "cjs",
	"dist/cjs/internal/Observable.js": "cjs",
	"dist/esm/index.js": "esm",
	"dist/esm/internal/Observable.js": "esm",
	"dist/esm5/index.js": "esm5",
	"dist/esm5/internal/Observable.js": "esm5",
};

/** A node_modules tree holding rxjs (none when `manifest` is null) beside an unrelated package. */
function rxjsTree({
	manifest = RXJS_MANIFEST,
	files = RXJS_FILES,
	other = {},
} = {}) {
	const root = mkdtempSync(join(tmpdir(), "node-modules-tree-test-"));
	if (manifest !== null) {
		const dir = join(root, "rxjs");
		writePackage(dir, manifest);
		for (const [name, body] of Object.entries(files)) {
			if (body === null) continue;
			mkdirSync(dirname(join(dir, name)), { recursive: true });
			writeFileSync(join(dir, name), body);
		}
	}
	writePackage(
		join(root, "other-pkg"),
		{ name: "other-pkg" },
		{
			"index.js": "module.exports = 1;",
			...other,
		},
	);
	return root;
}

/** Every file under root, relative, with its content. */
function snapshot(root) {
	const out = {};
	for (const entry of readdirSync(root, {
		recursive: true,
		withFileTypes: true,
	})) {
		if (!entry.isFile()) continue;
		const full = join(entry.parentPath, entry.name);
		out[relative(root, full).replaceAll("\\", "/")] = readFileSync(
			full,
			"utf8",
		);
	}
	return out;
}

function withRxjsTree(options, body) {
	const root = rxjsTree(options);
	try {
		body(root);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
}

test("pruneStandaloneRxjs omits the ESM builds and keeps CJS, license, notices and other packages", () => {
	withRxjsTree({}, (root) => {
		assert.equal(pruneStandaloneRxjs(root), 4);
		assert.deepEqual(Object.keys(snapshot(root)).sort(), [
			"other-pkg/index.js",
			"other-pkg/package.json",
			"rxjs/LICENSE.txt",
			"rxjs/NOTICE",
			"rxjs/dist/cjs/index.js",
			"rxjs/dist/cjs/internal/Observable.js",
			"rxjs/package.json",
		]);
		assert.equal(
			readFileSync(join(root, "rxjs", "dist", "cjs", "index.js"), "utf8"),
			"cjs",
		);
		assert.equal(
			readFileSync(join(root, "other-pkg", "index.js"), "utf8"),
			"module.exports = 1;",
		);
	});
});

test("pruneStandaloneRxjs returns 0 and touches nothing when rxjs is absent", () => {
	withRxjsTree({ manifest: null }, (root) => {
		const before = snapshot(root);
		assert.equal(pruneStandaloneRxjs(root), 0);
		assert.deepEqual(snapshot(root), before);
	});
});

function assertRejectedUntouched(options) {
	withRxjsTree(options, (root) => {
		const before = snapshot(root);
		assert.throws(() => pruneStandaloneRxjs(root), /RxJS/);
		assert.deepEqual(snapshot(root), before);
	});
}

test("pruneStandaloneRxjs rejects, deleting nothing, when a subpath export lets Node pick an alternate build", () => {
	// No node/require condition: Node falls through to default, the esm5 build.
	assertRejectedUntouched({
		manifest: {
			...RXJS_MANIFEST,
			exports: {
				...RXJS_MANIFEST.exports,
				"./operators": {
					es2015: "./dist/esm/operators/index.js",
					default: "./dist/esm5/operators/index.js",
				},
			},
		},
		files: {
			...RXJS_FILES,
			"dist/esm/operators/index.js": "esm",
			"dist/esm5/operators/index.js": "esm5",
		},
	});
});

test("pruneStandaloneRxjs rejects, deleting nothing, when the retained CJS entry is missing", () => {
	assertRejectedUntouched({
		files: { ...RXJS_FILES, "dist/cjs/index.js": null },
	});
});

test("pruneStandaloneRxjs rejects, deleting nothing, when another package imports rxjs/dist/esm5/index.js", () => {
	assertRejectedUntouched({
		other: {
			"index.js": 'const { Observable } = require("rxjs/dist/esm5/index.js");',
		},
	});
});
