// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../../../../..");
const threads = "packages/api/src/modules/threads/";
const panel = "packages/frontend/src/components/thread/panel/";

/** A source file with whitespace and trailing commas removed, so formatting never decides a match. */
function source(path: string): string {
	return readFileSync(join(root, path), "utf8")
		.replace(/\s+/g, "")
		.replace(/,([)\]}])/g, "$1");
}

describe("git operations architecture", () => {
	it("runs the dialog route and the agent tool through one GitActionsService.execute, and the branch action opens the dialog instead of asking the composer @behaviour:one-operation#shared", () => {
		const controller = source(`${threads}threads.controller.ts`);
		const watches = source(`${threads}thread-watches.service.ts`);
		const service = source(`${threads}git-actions.service.ts`);
		const actions = source(`${panel}details.actions.ts`);
		expect(controller).toContain(
			"this.gitActions.execute(input.id,input.command,input.repository)",
		);
		expect(watches).toContain(
			'this.gitActions.execute(id,{...input,action:"createPr"},input.repository,"agent")',
		);
		expect(service).toMatch(/asyncexecute\(/);
		expect(actions).toContain(
			'c.gitDialog?.(c.newBranch?.pushable?"branchAndPush":"createBranch")',
		);
		expect(actions).not.toMatch(/branch-ask|composer/i);
	});

	it("tries each stored credential before asking, excluding a denied one, and never reads an env token or logs in on its own @behaviour:exhaust-first#ladder", () => {
		const service = source(`${threads}git-actions.service.ts`);
		const write = source(`${threads}git-host-write.ts`);
		expect(service).toContain(
			'this.credentials.checkAccess(known.ref,true,"repository",excluded)',
		);
		expect(service).toContain("excluded.add(credential.key);continue;");
		for (const text of [service, write]) {
			expect(text).not.toMatch(/process\.env/);
			expect(text).not.toMatch(
				/\b(GITHUB_TOKEN|GH_TOKEN|GITLAB_TOKEN|GLAB_TOKEN)\b/,
			);
			expect(text).not.toMatch(/\b(gh|glab) auth\b|auth login/);
		}
	});
});
