// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Finishing a Bitbucket pull request through the public adapter and the `twg` reader. */

import type { PrDetail, PrFinishInput } from "@prismalens/contracts";
import { describe, expect, it } from "vitest";
import { bitbucket, twgReads } from "./bitbucket.js";

const HEAD = "d43c4e3ad3c34332c803a568f85f116e3ee58f19";
const UUID = "2f1d7c0e-5c4b-4a77-9a55-6d3f1f0a9e10";
const REPO = "team/repo";

const input = (method: PrFinishInput["method"] = "squash"): PrFinishInput => ({
	id: UUID,
	prId: UUID,
	headSha: HEAD,
	account: "alice",
	baseRef: "main",
	method,
	action: "merge",
	confirmKey: UUID,
});

const check = (
	type: string,
	over: Record<string, unknown> = {},
): Record<string, unknown> => ({
	type,
	status: "PASSED",
	required: true,
	blocking: false,
	...over,
});

const passing = () => [
	check("current_user_permission_check"),
	check("pullrequest_state_check"),
	check("git_mergeability_check", { reason: "clean" }),
];

const pullRequest = (
	branch: Record<string, unknown> = { merge_strategies: ["merge_commit", "squash"] },
) => ({
	id: 12,
	title: "Add retry",
	state: "OPEN",
	author: { nickname: "alice" },
	source: {
		branch: { name: "feature" },
		commit: { hash: HEAD },
		repository: { full_name: REPO },
	},
	destination: {
		branch: { name: "main", ...branch },
	},
	participants: [],
});

/** A stand-in `twg` CLI that records every call and answers by subcommand. */
function cli(answers: {
	doctor?: unknown;
	get?: unknown;
	mergeability?: unknown;
	merge?: unknown;
}) {
	const calls: string[][] = [];
	const run = async (args: string[]): Promise<unknown> => {
		calls.push(args);
		if (args.length === 0) return answers.doctor ?? null;
		if (args[0] === "prs" && args[1] === "get") return answers.get ?? null;
		if (args[0] === "prs" && args[1] === "mergeability")
			return answers.mergeability ?? null;
		if (args[0] === "prs" && args[1] === "merge") return answers.merge ?? null;
		throw new Error("unexpected twg call: " + args.join(" "));
	};
	return { calls, run, req: twgReads(REPO, run) };
}

const doctorOk = {
	data: { bitbucket: { ok: true, username: "alice" } },
};

async function readDetail(answers: Parameters<typeof cli>[0]) {
	const { req } = cli({ doctor: doctorOk, get: pullRequest(), ...answers });
	return (await bitbucket.read(req, REPO, 12, {})).detail;
}

describe("bitbucket viewer through twg", () => {
	it("reads the signed-in username from the CLI doctor", async () => {
		const { req, calls } = cli({ doctor: doctorOk });
		expect(await bitbucket.readViewer(req, {})).toBe("alice");
		expect(calls).toEqual([[]]);
	});

	it("returns null when the doctor reports the account is not ok", async () => {
		const { req } = cli({
			doctor: { data: { bitbucket: { ok: false, username: "alice" } } },
		});
		expect(await bitbucket.readViewer(req, {})).toBeNull();
	});
});

describe("bitbucket merge permission and strategies", () => {
	it("allows merging when every required check passes and lists the destination's strategies", async () => {
		const { req, calls } = cli({
			doctor: doctorOk,
			get: pullRequest(),
			mergeability: passing(),
		});
		const read = await bitbucket.read(req, REPO, 12, {});
		expect(read.detail.canMerge).toBe(true);
		expect(read.detail.complete).toBe(true);
		expect(read.detail.mergeMethods).toEqual(["merge", "squash"]);
		expect(calls).toContainEqual(["prs", "mergeability", "12", "--repo", REPO]);
	});

	it.each([
		[
			"the user permission check failed",
			[
				check("current_user_permission_check", { status: "FAILED" }),
				check("pullrequest_state_check"),
				check("git_mergeability_check", { reason: "clean" }),
			],
			true,
		],
		[
			"the mergeability check is blocking",
			[
				check("current_user_permission_check"),
				check("pullrequest_state_check"),
				check("git_mergeability_check", {
					status: "FAILED",
					blocking: true,
					reason: "conflicts",
				}),
			],
			true,
		],
		[
			"the user permission check is missing",
			[
				check("pullrequest_state_check"),
				check("git_mergeability_check", { reason: "clean" }),
			],
			false,
		],
		[
			"a required check has an unknown status",
			[
				check("current_user_permission_check"),
				check("pullrequest_state_check", { status: "SOMETHING_NEW" }),
				check("git_mergeability_check", { reason: "clean" }),
			],
			false,
		],
		["the CLI returns no mergeability answer", null, false],
		["the CLI returns an empty list", [], false],
	])("does not allow merging when %s", async (_name, mergeability, complete) => {
		const detail = await readDetail({ mergeability });
		expect(detail.canMerge).toBe(false);
		expect(detail.complete).toBe(complete);
	});

	it("offers no strategy the destination branch does not list", async () => {
		const detail = await readDetail({
			get: pullRequest({ merge_strategies: ["fast_forward"] }),
			mergeability: passing(),
		});
		expect(detail.mergeMethods).toEqual([]);
	});

	it("offers no strategy when the destination lists none", async () => {
		const detail = await readDetail({
			get: pullRequest({}),
			mergeability: passing(),
		});
		expect(detail.mergeMethods).toEqual([]);
	});
});

describe("bitbucket finish", () => {
	const detail = {
		canMerge: true,
		complete: true,
		mergeMethods: ["merge", "squash"],
	} as PrDetail;
	const base = "https://api.bitbucket.org/2.0";

	it("merges with the chosen strategy and waits for the host", async () => {
		const { req, calls } = cli({ merge: { state: "MERGED" } });
		await bitbucket.finish?.(req, REPO, 12, input("squash"), detail, base);
		expect(calls).toEqual([
			[
				"prs",
				"merge",
				"--pull-request",
				"12",
				"--merge-strategy",
				"squash",
				"--wait",
				"--wait-timeout",
				"10",
				"--repo",
				REPO,
			],
		]);
	});

	it("names Bitbucket's merge_commit strategy for a plain merge", async () => {
		const { req, calls } = cli({ merge: { state: "MERGED" } });
		await bitbucket.finish?.(req, REPO, 12, input("merge"), detail, base);
		expect(calls[0]?.slice(4, 6)).toEqual(["--merge-strategy", "merge_commit"]);
	});

	it("reports a pull request that is still open after the merge as unreachable", async () => {
		const { req } = cli({ merge: { state: "OPEN" } });
		await expect(
			bitbucket.finish?.(req, REPO, 12, input("squash"), detail, base),
		).rejects.toMatchObject({
			failure: "unreachable",
			message: "Check the merge result on Bitbucket.",
		});
	});
});
