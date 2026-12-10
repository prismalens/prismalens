// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	existsSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// A failing-write switch: a write to a ".tmp" path (or any fd write) throws.
const fault = vi.hoisted(() => ({ writeFails: false }));
vi.mock("node:fs", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:fs")>();
	return {
		...actual,
		writeFileSync: ((path: string, ...rest: unknown[]) => {
			if (fault.writeFails && String(path).endsWith(".tmp")) {
				// A partial temp file is on disk when the write fails.
				(actual.writeFileSync as (...a: unknown[]) => void)(path, "partial");
				throw new Error("disk full");
			}
			return (actual.writeFileSync as (...a: unknown[]) => void)(path, ...rest);
		}) as typeof actual.writeFileSync,
		writeSync: ((...args: unknown[]) => {
			if (fault.writeFails) throw new Error("disk full");
			return (actual.writeSync as (...a: unknown[]) => number)(...args);
		}) as typeof actual.writeSync,
	};
});
import { getConfig, resetConfig, SecretEnvVars, setSecretNotice } from "./index.js";

const KEY = "ab".repeat(32);
let outside: string;
const originalEnv = { ...process.env };

beforeEach(() => {
	outside = mkdtempSync(join(tmpdir(), "pl-getconfig-"));
	for (const env of Object.values(SecretEnvVars)) {
		delete process.env[env];
		delete process.env[`${env}_FILE`];
	}
	resetConfig();
	setSecretNotice(() => {});
});

afterEach(() => {
	fault.writeFails = false;
	resetConfig();
	process.env = { ...originalEnv };
	rmSync(outside, { recursive: true, force: true });
});

describe("getConfig secret resolution", () => {
	it("PRISMALENS_ENCRYPTION_KEY_FILE alone supplies the encryption key, trimmed, and no secrets/encryption.key is generated", () => {
		const file = join(outside, "enc-key");
		writeFileSync(file, `${KEY}\n`);
		process.env.PRISMALENS_ENCRYPTION_KEY_FILE = file;

		const config = getConfig();

		expect(config.PRISMALENS_ENCRYPTION_KEY).toBe(KEY);
		expect(
			existsSync(join(process.env.PRISMALENS_HOME as string, "secrets", "encryption.key")),
		).toBe(false);
	});

	it("with no env, getConfig generates the encryption key, auth secret and webhook secret into <home>/secrets/ with their file names", () => {
		// The file's home is shared by every test in it; start from an empty one.
		const root = process.env.PRISMALENS_TEST_ROOT as string;
		const sharedHome = process.env.PRISMALENS_HOME;
		const emptyHome = mkdtempSync(join(root, "pl-getconfig-home-"));
		process.env.PRISMALENS_HOME = emptyHome;
		try {
			const dir = join(emptyHome, "secrets");
			for (const name of ["encryption.key", "auth.secret", "webhook.secret"]) {
				expect(existsSync(join(dir, name))).toBe(false);
			}
			const config = getConfig();
			expect(readFileSync(join(dir, "encryption.key"), "utf-8")).toBe(config.PRISMALENS_ENCRYPTION_KEY);
			expect(readFileSync(join(dir, "auth.secret"), "utf-8")).toBe(config.PRISMALENS_AUTH_SECRET);
			expect(readFileSync(join(dir, "webhook.secret"), "utf-8")).toBe(config.PRISMALENS_WEBHOOK_SECRET);
		} finally {
			process.env.PRISMALENS_HOME = sharedHome;
			rmSync(emptyHome, { recursive: true, force: true });
		}
	});

	it("a failed write of a legacy PRISMALENS_ENCRYPTION_KEY_FILE throws its error and leaves the legacy file, no secrets/encryption.key and no .tmp; the retry returns the legacy value, moves it into secrets/encryption.key and deletes the legacy file", () => {
		const root = process.env.PRISMALENS_TEST_ROOT as string;
		const sharedHome = process.env.PRISMALENS_HOME;
		const home = mkdtempSync(join(root, "pl-getconfig-legacy-"));
		process.env.PRISMALENS_HOME = home;
		const legacy = join(home, "PRISMALENS_ENCRYPTION_KEY_FILE");
		const moved = join(home, "secrets", "encryption.key");
		writeFileSync(legacy, `${KEY}\n`);
		try {
			fault.writeFails = true;
			expect(() => getConfig()).toThrow("disk full");
			expect(readFileSync(legacy, "utf-8")).toBe(`${KEY}\n`);
			expect(existsSync(moved)).toBe(false);
			expect(readdirSync(join(home, "secrets"))).toEqual([]);

			fault.writeFails = false;
			resetConfig();
			const config = getConfig();
			expect(config.PRISMALENS_ENCRYPTION_KEY).toBe(KEY);
			expect(readFileSync(moved, "utf-8")).toBe(KEY);
			expect(existsSync(legacy)).toBe(false);
			expect(readdirSync(join(home, "secrets")).sort()).toEqual([
				"auth.secret",
				"encryption.key",
				"webhook.secret",
			]);
		} finally {
			process.env.PRISMALENS_HOME = sharedHome;
			rmSync(home, { recursive: true, force: true });
		}
	});
});
