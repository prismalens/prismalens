// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// The managed-install nightly's wiring: probe and conformance install as the product does,
// the report job writes the compat manifest, and adapters publish over OIDC alone.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parse } from "yaml";

const load = (name) =>
	parse(
		readFileSync(
			new URL(`../.github/workflows/${name}`, import.meta.url),
			"utf8",
		),
	);
const watch = load("agent-release-watch.yml");
const bump = load("agent-bump.yml");
const publisher = load("publish-agent-adapters.yml");

const steps = (job) => job.steps ?? [];
const runs = (job) =>
	steps(job)
		.map((step) => step.run ?? "")
		.join("\n");

test("the probe job probes pins and product installs of every agent, read-only", () => {
	const { probe } = watch.jobs;
	assert.match(runs(probe), /node scripts\/agent-probe\.mjs --all/);
	assert.match(
		runs(probe),
		/node scripts\/agent-install-as-product\.mjs --all/,
	);
	assert.deepEqual(probe.permissions, { contents: "read" });
});

test("the report job waits on probe and bump, and applies both kinds of evidence", () => {
	const { report } = watch.jobs;
	assert.deepEqual([report.needs].flat().sort(), ["bump", "probe"]);
	const applying = steps(report).find((step) =>
		/node \S*scripts\/agent-compat\.mjs apply/.test(step.run ?? ""),
	);
	assert.ok(applying, "no step applies the evidence to the manifest");
	assert.match(applying.run, /probe-failures-\*\.tsv/);
	assert.match(applying.run, /leg-\*\.json/);

	const downloaded = steps(report)
		.filter((step) => step.uses?.startsWith("actions/download-artifact@"))
		.map((step) => new RegExp(`^${step.with.pattern.replaceAll("*", ".*")}$`));
	for (const [job, file] of [
		[watch.jobs.probe, "probe-failures-"],
		[bump.jobs.conformance, "leg-"],
	]) {
		const uploaded = steps(job)
			.filter((step) => step.with?.path?.includes(file))
			.map((step) => step.with.name.replace(/\$\{\{.*?\}\}/g, "x"));
		assert.ok(
			uploaded.some((name) => downloaded.some((glob) => glob.test(name))),
			`report downloads none of the ${file} artifacts: ${uploaded}`,
		);
	}
});

test("a dry run neither pushes the manifest nor files issues", () => {
	const { report } = watch.jobs;
	const pushes = steps(report).filter((step) =>
		/git\b.*\bpush\b/.test(step.run ?? ""),
	);
	assert.notEqual(pushes.length, 0, "the report job pushes the manifest");
	for (const step of pushes)
		assert.match(
			JSON.stringify([report.if, step.if, step.env, step.run]),
			/dry.?run/i,
		);
	const filing = steps(report).filter(
		(step) => step.uses === "./.github/actions/report-failure",
	);
	assert.equal(filing.length, 1);
	assert.match(`${report.if} ${filing[0].if}`, /inputs\.dry-run/);
});

test("the catalogue PR copies the compat branch's manifest into the bundled fallback", () => {
	const { models } = watch.jobs;
	const bundled = "packages/@prismalens/config/src/agent-compat.json";
	assert.ok(
		steps(models).some(
			({ run = "" }) => /\bagent-compat\b/.test(run) && run.includes(bundled),
		),
		"no step writes the bundled fallback",
	);
	const pr = steps(models).find((step) =>
		step.uses?.startsWith("peter-evans/create-pull-request@"),
	);
	assert.ok(pr.with["add-paths"].split("\n").includes(bundled));
});

test("conformance installs the candidate as the product does and admits it from that bin", () => {
	const { conformance } = bump.jobs;
	const all = steps(conformance);
	const installer = all.findIndex((step) =>
		/node scripts\/agent-install-as-product\.mjs .*--candidate/.test(
			step.run ?? "",
		),
	);
	assert.notEqual(installer, -1, "no product install of the candidate");
	assert.equal(all[installer].if, undefined, "every OS leg installs");
	const admission = all.findIndex((step) =>
		step.run?.includes("scripts/admission-fake.mjs"),
	);
	assert.ok(installer < admission, "install precedes admission");
	assert.match(all[admission].run, /PATH="\$MANAGED_AGENT_BIN:\$PATH"/);
	assert.doesNotMatch(all[admission].run, /agent-locks\.mjs install/);
	// The installer is what exports the bin the admission step reads.
	const script = readFileSync(
		new URL("agent-install-as-product.mjs", import.meta.url),
		"utf8",
	);
	assert.match(script, /GITHUB_ENV, `MANAGED_AGENT_BIN=/);
});

test("the adapter publisher runs on a schedule and as a called workflow", () => {
	assert.ok(Object.hasOwn(publisher.on, "workflow_call"));
	assert.equal(publisher.on.schedule.length, 1);
});

test("only the separate publish job holds OIDC, and publishes with provenance and no token", () => {
	assert.equal(publisher.permissions["id-token"], undefined);
	const holders = Object.entries(publisher.jobs)
		.filter(([, job]) => job.permissions?.["id-token"] === "write")
		.map(([name]) => name);
	assert.deepEqual(holders, ["publish"]);
	const { publish } = publisher.jobs;
	assert.ok(
		!steps(publish).some((step) => step.uses?.startsWith("actions/checkout@")),
		"the OIDC job checks out no repository code",
	);
	assert.match(runs(publish), /npm publish .*--provenance/);
	assert.doesNotMatch(
		JSON.stringify(publisher),
		/NODE_AUTH_TOKEN|NPM_TOKEN|_authToken|secrets\./,
	);
});
