import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import {
	AgentCompatSchema,
	comparableAgentVersion,
	validAgentVersion,
} from "../packages/@prismalens/config/dist/agent-compat.js";
import { managedComponents } from "../packages/@prismalens/config/dist/providers/harness.js";

const platforms = new Map([
	["ubuntu-latest", "linux"],
	["macos-latest", "darwin"],
	["windows-latest", "win32"],
]);

function evidence(file) {
	const text = readFileSync(file, "utf8");
	const probe = /^probe-failures-(.+)\.tsv$/.exec(basename(file));
	if (!probe) {
		assert.match(basename(file), /^leg-.+\.json$/);
		return [JSON.parse(text)];
	}
	return text
		.split(/\r?\n/)
		.filter(Boolean)
		.map((line) => {
			const fields = line.split("\t");
			assert.equal(fields.length, 4);
			const [component, version, result, note] = fields;
			assert.ok(["pass", "fail", "unrated"].includes(result));
			return {
				component,
				version,
				os: probe[1],
				tier: 1,
				ok: result === "unrated" ? null : result === "pass",
				note,
			};
		});
}

function ratings(files) {
	const results = new Map();
	for (const file of files) {
		try {
			for (const { component, version, os, tier, ok, note } of evidence(file)) {
				assert.ok(Object.hasOwn(managedComponents, component));
				assert.ok(validAgentVersion(component, version));
				assert.ok(platforms.has(os) && [1, 2].includes(tier));
				assert.ok(ok === null || typeof ok === "boolean");
				assert.equal(typeof note, "string");
				const key = `${component}@${comparableAgentVersion(component, version)}`;
				if (!results.has(key))
					results.set(key, { component, version, byOs: new Map() });
				const { byOs } = results.get(key);
				const platform = platforms.get(os);
				// A failure outweighs an inconclusive run, which blocks a pass from clearing a rule.
				const priority = ok === null ? 3 : ok ? 4 : tier;
				if ((byOs.get(platform)?.priority ?? 5) > priority)
					byOs.set(platform, {
						priority,
						note: note.split(/[\r\n]/)[0].slice(0, 500),
					});
			}
		} catch (error) {
			throw new Error(`Invalid evidence in ${file}`, { cause: error });
		}
	}
	return results.values();
}

function apply(manifest, { component, version, byOs }) {
	for (const [platform, result] of byOs)
		if (result.priority === 3) byOs.delete(platform);
	if (!byOs.size) return;
	const entry = manifest.components[component] ?? { ranges: [], withdrawn: [] };
	const range = `=${version}`;
	const exact = comparableAgentVersion(component, range);
	const keep = entry.ranges.flatMap((rule) => {
		if (
			rule.by !== "nightly" ||
			comparableAgentVersion(component, rule.range) !== exact
		)
			return [rule];
		const os = (rule.os ?? [...platforms.values()]).filter(
			(platform) => !byOs.has(platform),
		);
		return os.length ? [{ ...rule, os }] : [];
	});
	const next = [];
	for (const [platform, { priority, note }] of byOs) {
		if (priority === 4) continue;
		const rating = priority === 1 ? "broken" : "graceful";
		const match = next.find(
			(rule) => rule.rating === rating && rule.note === note,
		);
		if (match) match.os.push(platform);
		else next.push({ range, rating, os: [platform], note, by: "nightly" });
	}
	entry.ranges = [...next, ...keep];
	if (entry.ranges.length || entry.withdrawn.length)
		manifest.components[component] = entry;
	else delete manifest.components[component];
}

const [command, ...files] = process.argv.slice(2);
assert.ok(
	command === "apply" && files.length,
	"usage: agent-compat.mjs apply <results...>",
);
const target = "agent-compat.json";
let manifest;
try {
	manifest = AgentCompatSchema.parse(JSON.parse(readFileSync(target, "utf8")));
} catch (error) {
	throw new Error(`Invalid ${target}`, { cause: error });
}
for (const result of ratings(files)) apply(manifest, result);
writeFileSync(
	target,
	`${JSON.stringify(AgentCompatSchema.parse(manifest), null, "\t")}\n`,
);
