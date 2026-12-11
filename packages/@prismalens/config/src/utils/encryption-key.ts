// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { randomBytes } from "node:crypto";
import {
	existsSync,
	linkSync,
	mkdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { dirname, resolve } from "node:path";
import { ensureAppDataDir, getAppDataDir } from "./app-data.js";
import {
	FILE_SUFFIX,
	legacySecretPath,
	type SecretEnvVar,
	SecretEnvVars,
	secretPath,
} from "./secrets.js";

const KEY_LENGTH = 32; // 32 bytes = 64 hex chars

/**
 * Generate a new encryption key (64 hex characters).
 *
 * @returns 64-character hex string suitable for AES-256 encryption
 */
export function generateEncryptionKey(): string {
	return randomBytes(KEY_LENGTH).toString("hex");
}

/**
 * Generic secret resolver with file-based persistence.
 *
 * 1. The env var itself (e.g. PRISMALENS_AUTH_SECRET=...).
 * 2. `<ENV>_FILE`, a path the user chose (e.g. /run/secrets/auth); one that cannot be read
 *    fails by name rather than quietly generating a different secret.
 * 3. `<home>/secrets/<name>`, created 0600 on first run. A file under the earlier name,
 *    `<home>/PRISMALENS_X_FILE`, is moved there first (`upgrade` rewrites its content).
 */
function getOrCreateSecret(
	envName: SecretEnvVar,
	generate: () => string = () => randomBytes(KEY_LENGTH).toString("hex"),
	upgrade: (legacy: string) => string = (legacy) => legacy,
): string {
	const direct = process.env[envName];
	if (direct) return direct;

	const chosen = process.env[`${envName}${FILE_SUFFIX}`];
	if (chosen) {
		try {
			return readFileSync(resolve(chosen), "utf-8").trim();
		} catch (e) {
			throw new Error(
				`${envName}${FILE_SUFFIX} is ${chosen}, which cannot be read: ${(e as Error).message}`,
			);
		}
	}

	const home = getAppDataDir();
	const path = secretPath(home, envName);
	if (existsSync(path)) return readFileSync(path, "utf-8").trim();

	ensureAppDataDir();
	mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
	const legacy = legacySecretPath(home, envName);
	const moved = existsSync(legacy)
		? upgrade(readFileSync(legacy, "utf-8").trim())
		: null;
	const secret = moved ?? generate();
	// Written whole to a temp file, then linked into place: a failed write leaves no
	// empty secret behind, and a concurrent process that linked first wins for both.
	const temp = `${path}.${process.pid}.tmp`;
	try {
		writeFileSync(temp, secret, { mode: 0o600, flag: "w" });
		linkSync(temp, path);
	} catch (err: unknown) {
		if ((err as NodeJS.ErrnoException).code === "EEXIST")
			return readFileSync(path, "utf-8").trim();
		throw err;
	} finally {
		rmSync(temp, { force: true });
	}
	if (moved !== null) rmSync(legacy, { force: true });
	else secretNotice(envName, path);
	return secret;
}

export type SecretNotice = (envName: SecretEnvVar, path: string) => void;

let secretNotice: SecretNotice = (envName, path) => {
	process.stderr.write(`[prismalens] Generated ${envName} → ${path}\n`);
};

/** `pl up` prints the line in its own console style (#673 w55). */
export function setSecretNotice(notice: SecretNotice): void {
	secretNotice = notice;
}

/**
 * Get or create the encryption key.
 * Used for AES-256 encryption of sensitive data at rest.
 */
export function getOrCreateEncryptionKey(): string {
	return getOrCreateSecret(SecretEnvVars.ENCRYPTION_KEY);
}

/**
 * Get or create the auth session secret.
 * Used by Better Auth for session signing.
 */
export function getOrCreateAuthSecret(): string {
	return getOrCreateSecret(SecretEnvVars.AUTH_SECRET);
}

/**
 * Get or create the webhook signature secret.
 * Used for HMAC-SHA256 verification of inbound webhooks.
 */
export function getOrCreateWebhookSecret(): string {
	return getOrCreateSecret(SecretEnvVars.WEBHOOK_SECRET);
}

export interface VapidKeys {
	publicKey: string;
	privateKey: string;
}

/** `vapid.json`: `{"version":1,"publicKey":"<b64url>","privateKey":"<b64url>"}`. */
function vapidFile(keys: VapidKeys): string {
	return JSON.stringify({ version: 1, ...keys });
}

/** The file's JSON, or the env var's and earlier file's `<publicKey>.<privateKey>`. */
function parseVapid(raw: string): VapidKeys | null {
	if (raw.startsWith("{")) {
		try {
			const v = JSON.parse(raw) as Partial<VapidKeys> & { version?: unknown };
			return v.version === 1 &&
				typeof v.publicKey === "string" &&
				typeof v.privateKey === "string" &&
				v.publicKey &&
				v.privateKey
				? { publicKey: v.publicKey, privateKey: v.privateKey }
				: null;
		} catch {
			return null;
		}
	}
	const [publicKey, privateKey, extra] = raw.split(".");
	return publicKey && privateKey && extra === undefined
		? { publicKey, privateKey }
		: null;
}

/**
 * Get or create the Web Push VAPID pair (#859), stored like the other secrets.
 * The caller supplies the generator so key making stays in the push library.
 */
export function getOrCreateVapidKeys(generate: () => VapidKeys): VapidKeys {
	const raw = getOrCreateSecret(
		SecretEnvVars.VAPID_KEYS,
		() => vapidFile(generate()),
		(legacy) => {
			const keys = parseVapid(legacy);
			return keys ? vapidFile(keys) : legacy;
		},
	);
	const keys = parseVapid(raw);
	if (!keys)
		throw new Error(
			`${SecretEnvVars.VAPID_KEYS} must read "<publicKey>.<privateKey>", and vapid.json {"version":1,"publicKey":…,"privateKey":…}`,
		);
	return keys;
}
