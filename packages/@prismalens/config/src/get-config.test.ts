// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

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

});
