// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { pruneDesktopCompilers } from "./sqlite-compilers.mjs";

const VARIANTS = ["fast", "small"];
const DROPPED_PROVIDERS = ["cockroachdb", "mysql", "postgresql", "sqlserver"];
const EXTENSIONS = ["js", "mjs"];

const compilerName = (variant, provider, ext) =>
	`query_compiler_${variant}_bg.${provider}.wasm-base64.${ext}`;

const droppedNames = VARIANTS.flatMap((v) =>
	DROPPED_PROVIDERS.flatMap((p) =>
		EXTENSIONS.map((e) => compilerName(v, p, e)),
	),
);
const sqliteNames = VARIANTS.flatMap((v) =>
	EXTENSIONS.map((e) => compilerName(v, "sqlite", e)),
);
const otherNames = [
	"query_compiler_fast_bg.mjs",
	"query_compiler_small_bg.mjs",
	"wasm-compiler-edge.mjs",
	"index.js",
	"LICENSE",
	"notes.txt",
];

const generatedClient = (provider, importedProvider = "sqlite") =>
	[
		`config.runtimeDataModel = {}`,
		`"activeProvider": "${provider}",`,
		`config.compilerWasm = {`,
		`  getQueryCompilerWasmModule: async () => {`,
		`    const { wasm } = await import("@prisma/client/runtime/query_compiler_fast_bg.${importedProvider}.wasm-base64.mjs")`,
		`    return wasm`,
		`  }`,
		`}`,
		``,
	].join("\n");

let nodeModules;
let runtimeDir;
let clientFile;

const writeClient = (file, content) => {
	mkdirSync(join(file, ".."), { recursive: true });
	writeFileSync(file, content);
};

const listRuntime = () => readdirSync(runtimeDir).sort();

const otherClientFile = () =>
	join(
		nodeModules,
		"other-pkg",
		"dist",
		"prisma",
		"generated",
		"internal",
		"class.js",
	);

beforeEach(() => {
	nodeModules = mkdtempSync(join(tmpdir(), "sqlite-compilers-"));
	runtimeDir = join(nodeModules, "@prisma", "client", "runtime");
	mkdirSync(runtimeDir, { recursive: true });
	for (const name of [...droppedNames, ...sqliteNames, ...otherNames]) {
		writeFileSync(join(runtimeDir, name), `// ${name}\n`);
	}
	writeFileSync(join(nodeModules, "@prisma", "client", "LICENSE"), "license\n");
	clientFile = join(
		nodeModules,
		"@prismalens",
		"database",
		"dist",
		"prisma",
		"generated",
		"internal",
		"class.js",
	);
	writeClient(clientFile, generatedClient("sqlite"));
});

afterEach(() => {
	rmSync(nodeModules, { recursive: true, force: true });
});

describe("pruneDesktopCompilers", () => {
	it("drops exactly the 16 non-SQLite compiler files and keeps everything else", () => {
		expect(droppedNames).toHaveLength(16);
		expect(listRuntime()).toEqual(
			[...droppedNames, ...sqliteNames, ...otherNames].sort(),
		);

		const dropped = pruneDesktopCompilers(nodeModules);

		expect(dropped).toBe(16);
		expect(listRuntime()).toEqual([...sqliteNames, ...otherNames].sort());
		expect(existsSync(join(nodeModules, "@prisma", "client", "LICENSE"))).toBe(
			true,
		);
		expect(existsSync(clientFile)).toBe(true);
	});

	it("drops nothing on a second run", () => {
		expect(pruneDesktopCompilers(nodeModules)).toBe(16);
		const afterFirst = listRuntime();

		expect(pruneDesktopCompilers(nodeModules)).toBe(0);
		expect(listRuntime()).toEqual(afterFirst);
	});

	describe("rejects before deleting anything", () => {
		const expectRejected = (message) => {
			const before = listRuntime();
			expect(() => pruneDesktopCompilers(nodeModules)).toThrow(message);
			expect(listRuntime()).toEqual(before);
		};

		it("when the generated client declares a non-sqlite provider", () => {
			writeClient(clientFile, generatedClient("postgresql"));
			expectRejected(/Unsupported Prisma provider postgresql/);
		});

		it("when the generated client imports a module that would be dropped", () => {
			writeClient(clientFile, generatedClient("sqlite", "postgresql"));
			expectRejected(
				/Desktop client references query_compiler_fast_bg\.postgresql\.wasm-base64\.mjs/,
			);
		});

		it("when another package ships a client with a non-sqlite provider", () => {
			writeClient(otherClientFile(), generatedClient("mysql"));
			expectRejected(/Unsupported Prisma provider mysql/);
		});

		it("when another package ships a client importing a dropped module", () => {
			writeClient(otherClientFile(), generatedClient("sqlite", "sqlserver"));
			expectRejected(
				/Desktop client references query_compiler_fast_bg\.sqlserver\.wasm-base64\.mjs/,
			);
		});

		it("when no generated client exists", () => {
			rmSync(join(nodeModules, "@prismalens"), {
				recursive: true,
				force: true,
			});
			expectRejected(/No SQLite Prisma client/);
		});
	});
});
