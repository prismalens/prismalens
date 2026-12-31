// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestProject } from "vitest/node";

declare module "vitest" {
	export interface ProvidedContext {
		/** The Git HTTP fixture's self-signed certificate, made once per run. */
		gitFixtureCert: { key: string; cert: string; caFile: string };
	}
}

/**
 * Generating a key in a test's hook cost one cold `openssl` launch per test and once ran
 * past the 10 s hook limit on Windows, so the run makes one certificate before any test.
 */
export default function setup(project: TestProject): () => void {
	const dir = mkdtempSync(join(tmpdir(), "pl-git-cert-"));
	const keyFile = join(dir, "key.pem");
	const caFile = join(dir, "cert.pem");
	execFileSync(
		"openssl",
		[
			"req",
			"-x509",
			"-newkey",
			"rsa:2048",
			"-nodes",
			"-keyout",
			keyFile,
			"-out",
			caFile,
			"-days",
			"1",
			"-subj",
			"/CN=127.0.0.1",
			"-addext",
			"subjectAltName=IP:127.0.0.1,DNS:localhost",
		],
		{ stdio: "ignore" },
	);
	project.provide("gitFixtureCert", {
		key: readFileSync(keyFile, "utf8"),
		cert: readFileSync(caFile, "utf8"),
		caFile,
	});
	return () => rmSync(dir, { recursive: true, force: true });
}
