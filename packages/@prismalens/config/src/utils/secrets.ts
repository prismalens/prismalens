// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Single source of truth for secret env var names and file naming convention.
 *
 * The _FILE suffix follows Docker/K8s secrets convention:
 * - ENV_VAR: direct value
 * - ENV_VAR_FILE: path to file containing the value
 * - <home>/secrets/<name>: auto-generated default file ({@link SecretFiles})
 */

import { join } from "node:path";

export const FILE_SUFFIX = "_FILE" as const;

export const SecretEnvVars = {
	ENCRYPTION_KEY: "PRISMALENS_ENCRYPTION_KEY",
	AUTH_SECRET: "PRISMALENS_AUTH_SECRET",
	WEBHOOK_SECRET: "PRISMALENS_WEBHOOK_SECRET",
	/** Web Push signing pair, `<publicKey>.<privateKey>` in base64url (#859). */
	VAPID_KEYS: "PRISMALENS_VAPID_KEYS",
} as const;

export type SecretEnvVar = (typeof SecretEnvVars)[keyof typeof SecretEnvVars];

/** Each secret's file under `<home>/secrets/` (fslayout1 §2.5). */
export const SecretFiles: Readonly<Record<SecretEnvVar, string>> = {
	[SecretEnvVars.ENCRYPTION_KEY]: "encryption.key",
	[SecretEnvVars.AUTH_SECRET]: "auth.secret",
	[SecretEnvVars.WEBHOOK_SECRET]: "webhook.secret",
	[SecretEnvVars.VAPID_KEYS]: "vapid.json",
};

/** Where a home keeps `envName`'s generated secret. */
export function secretPath(home: string, envName: SecretEnvVar): string {
	return join(home, "secrets", SecretFiles[envName]);
}

/** The earlier name, `<home>/PRISMALENS_X_FILE`, moved into {@link secretPath} on first read (#1375). */
export function legacySecretPath(home: string, envName: SecretEnvVar): string {
	return join(home, `${envName}${FILE_SUFFIX}`);
}
