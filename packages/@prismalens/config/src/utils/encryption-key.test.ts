// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	getOrCreateAuthSecret,
	getOrCreateEncryptionKey,
	getOrCreateVapidKeys,
	getOrCreateWebhookSecret,
	setSecretNotice,
} from "./encryption-key.js";
import {
	FILE_SUFFIX,
	legacySecretPath,
	SecretEnvVars,
	SecretFiles,
	secretPath,
} from "./secrets.js";

const POSIX_ONLY = process.platform === "win32";
const WEBHOOK = SecretEnvVars.WEBHOOK_SECRET;
const VAPID = SecretEnvVars.VAPID_KEYS;
const PAIR = { publicKey: "PUB_b64url", privateKey: "PRIV_b64url" };

let home: string;
const originalEnv = { ...process.env };

beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), "pl-secrets-"));
	process.env.PRISMALENS_HOME = home;
	for (const env of Object.values(SecretEnvVars)) {
		delete process.env[env];
		delete process.env[`${env}${FILE_SUFFIX}`];
	}
});

afterEach(() => {
	setSecretNotice(() => {});
	process.env = { ...originalEnv };
	rmSync(home, { recursive: true, force: true });
});

describe("secret file names", () => {
	it("SecretFiles maps each env var to its file name", () => {
		expect(SecretFiles).toEqual({
			PRISMALENS_ENCRYPTION_KEY: "encryption.key",
			PRISMALENS_AUTH_SECRET: "auth.secret",
			PRISMALENS_WEBHOOK_SECRET: "webhook.secret",
			PRISMALENS_VAPID_KEYS: "vapid.json",
		});
	});

	it("secretPath is <home>/secrets/<file> and legacySecretPath is <home>/<ENV>_FILE", () => {
		expect(secretPath(home, WEBHOOK)).toBe(join(home, "secrets", "webhook.secret"));
		expect(legacySecretPath(home, WEBHOOK)).toBe(
			join(home, "PRISMALENS_WEBHOOK_SECRET_FILE"),
		);
		expect(FILE_SUFFIX).toBe("_FILE");
	});
});

describe("getOrCreateSecret through the public getters", () => {
	it("generating a webhook secret notifies once with (env name, <home>/secrets/webhook.secret) and a second call reads it back without notifying", () => {
		const calls: Array<[string, string]> = [];
		setSecretNotice((envName, path) => {
			calls.push([envName, path]);
		});

		const first = getOrCreateWebhookSecret();
		expect(first).toMatch(/^[0-9a-f]{64}$/);
		expect(calls).toEqual([[WEBHOOK, join(home, "secrets", "webhook.secret")]]);
		expect(readFileSync(secretPath(home, WEBHOOK), "utf-8")).toBe(first);

		expect(getOrCreateWebhookSecret()).toBe(first);
		expect(calls).toHaveLength(1);
	});

	it("each secret is generated into its own file under secrets/ and nothing is written to the home root", () => {
		const key = getOrCreateEncryptionKey();
		const auth = getOrCreateAuthSecret();
		expect(readFileSync(join(home, "secrets", "encryption.key"), "utf-8")).toBe(key);
		expect(readFileSync(join(home, "secrets", "auth.secret"), "utf-8")).toBe(auth);
		expect(readdirSync(join(home, "secrets")).sort()).toEqual([
			"auth.secret",
			"encryption.key",
		]);
		expect(readdirSync(home)).toEqual(["secrets"]);
	});

	it.skipIf(POSIX_ONLY)(
		"a generated secret is mode 0600 inside a secrets/ directory of mode 0700",
		() => {
			getOrCreateWebhookSecret();
			expect(statSync(join(home, "secrets")).mode & 0o777).toBe(0o700);
			expect(statSync(secretPath(home, WEBHOOK)).mode & 0o777).toBe(0o600);
		},
	);

	it("the env var wins over everything and writes no file", () => {
		process.env[WEBHOOK] = "from-env";
		process.env[`${WEBHOOK}${FILE_SUFFIX}`] = join(home, "nope");
		expect(getOrCreateWebhookSecret()).toBe("from-env");
		expect(existsSync(join(home, "secrets"))).toBe(false);
	});

	it("<ENV>_FILE pointing outside the home is read and trimmed, and no secrets/ file is created", () => {
		const outside = mkdtempSync(join(tmpdir(), "pl-secrets-out-"));
		try {
			const file = join(outside, "chosen");
			writeFileSync(file, "  chosen-value\n");
			process.env[`${WEBHOOK}${FILE_SUFFIX}`] = file;
			expect(getOrCreateWebhookSecret()).toBe("chosen-value");
			expect(existsSync(join(home, "secrets"))).toBe(false);
		} finally {
			rmSync(outside, { recursive: true, force: true });
		}
	});

	it("an unreadable <ENV>_FILE throws a message naming the variable and path, and generates nothing", () => {
		const missing = join(home, "missing-secret");
		process.env[`${WEBHOOK}${FILE_SUFFIX}`] = missing;
		expect(() => getOrCreateWebhookSecret()).toThrow(
			`${WEBHOOK}_FILE is ${missing}, which cannot be read:`,
		);
		expect(existsSync(join(home, "secrets"))).toBe(false);
	});

	it("an existing secrets/ file is returned trimmed", () => {
		mkdirSync(join(home, "secrets"));
		writeFileSync(secretPath(home, WEBHOOK), "stored\n");
		expect(getOrCreateWebhookSecret()).toBe("stored");
	});

	it("a legacy <home>/PRISMALENS_WEBHOOK_SECRET_FILE moves to secrets/webhook.secret with its content, the legacy file is deleted and no notice fires", () => {
		const calls: string[] = [];
		setSecretNotice((_e, p) => calls.push(p));
		writeFileSync(legacySecretPath(home, WEBHOOK), "legacy-value\n");

		expect(getOrCreateWebhookSecret()).toBe("legacy-value");
		expect(readFileSync(secretPath(home, WEBHOOK), "utf-8")).toBe("legacy-value");
		expect(existsSync(legacySecretPath(home, WEBHOOK))).toBe(false);
		expect(calls).toEqual([]);
	});

	it("when both exist, the secrets/ file wins and the legacy file is left alone", () => {
		mkdirSync(join(home, "secrets"));
		writeFileSync(secretPath(home, WEBHOOK), "new");
		writeFileSync(legacySecretPath(home, WEBHOOK), "old");
		expect(getOrCreateWebhookSecret()).toBe("new");
		expect(readFileSync(legacySecretPath(home, WEBHOOK), "utf-8")).toBe("old");
	});
});

describe("getOrCreateVapidKeys", () => {
	it("generates vapid.json holding exactly {version,publicKey,privateKey} and returns the pair", () => {
		let calls = 0;
		const keys = getOrCreateVapidKeys(() => {
			calls++;
			return PAIR;
		});
		expect(keys).toEqual(PAIR);
		expect(calls).toBe(1);
		expect(readFileSync(join(home, "secrets", "vapid.json"), "utf-8")).toBe(
			'{"version":1,"publicKey":"PUB_b64url","privateKey":"PRIV_b64url"}',
		);
		expect(getOrCreateVapidKeys(() => ({ publicKey: "x", privateKey: "y" }))).toEqual(PAIR);
	});

	it("accepts the dotted <pub>.<priv> form from the env var and writes no file", () => {
		process.env[VAPID] = "EPUB.EPRIV";
		expect(getOrCreateVapidKeys(() => PAIR)).toEqual({
			publicKey: "EPUB",
			privateKey: "EPRIV",
		});
		expect(existsSync(join(home, "secrets"))).toBe(false);
	});

	it("migrates a legacy dotted PRISMALENS_VAPID_KEYS_FILE to vapid.json and deletes the legacy file", () => {
		writeFileSync(legacySecretPath(home, VAPID), "LPUB.LPRIV\n");
		expect(getOrCreateVapidKeys(() => PAIR)).toEqual({
			publicKey: "LPUB",
			privateKey: "LPRIV",
		});
		expect(readFileSync(secretPath(home, VAPID), "utf-8")).toBe(
			'{"version":1,"publicKey":"LPUB","privateKey":"LPRIV"}',
		);
		expect(existsSync(legacySecretPath(home, VAPID))).toBe(false);
	});

	it("rejects a vapid value that is neither JSON version 1 nor <pub>.<priv>, naming the variable", () => {
		process.env[VAPID] = "no-dot-here";
		expect(() => getOrCreateVapidKeys(() => PAIR)).toThrow(
			`${VAPID} must read "<publicKey>.<privateKey>"`,
		);
	});
});
