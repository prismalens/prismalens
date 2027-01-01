import {
	appendFileSync,
	mkdtempSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { AgentChannels } from "../apps/runtime/dist/src/agents/harness/agent-channels.js";
import {
	AgentInstallService,
	qualifyAgent,
} from "../apps/runtime/dist/src/agents/harness/agent-install.service.js";
import {
	homePaths,
	managedComponents,
} from "../apps/runtime/dist/src/host/config/index.js";
import { validAgentVersion } from "../packages/wire/dist/config/agent-compat.js";
import { agentPins } from "./agent-pins.mjs";
import { finished } from "./agent-report-rows.mjs";

const home = mkdtempSync(join(tmpdir(), "agent qualification "));
const channels = new AgentChannels({ home, checksOn: () => true });
const paths = homePaths({ PRISMALENS_HOME: home }, process.platform, {
	inspect: false,
});

async function install(component, version, reportFacts) {
	const installer = new AgentInstallService({
		home,
		channels,
		// An adapter is qualified with the agent CLI downloaded just before it.
		launchSettings: async () => ({ source: "managed" }),
		qualify: (staged) => qualifyAgent(staged, reportFacts),
	});
	await installer.install(component, version);
	const dir = join(paths.agentBin(component), version);
	const marker = JSON.parse(readFileSync(join(dir, ".complete"), "utf8"));
	return [
		dirname(join(dir, marker.entry)),
		...marker.pathDirs.map((part) => join(dir, part)),
	];
}

/** The failure in one line; the installer puts what went wrong in `cause`. */
function reasonOf(error) {
	const cause = error?.cause?.message ?? error?.cause;
	return [error?.message ?? String(error), cause]
		.filter(Boolean)
		.map((part) => (typeof part === "string" ? part : JSON.stringify(part)))
		.join(": ")
		.replace(/\s+/g, " ");
}

/** `failures` also takes the failing rows, in the form scripts/agent-report-rows.mjs reads. */
async function probeAll(file, failures) {
	const rows = [];
	const report = (component, version, reason) =>
		appendFileSync(
			failures,
			`${component}\tmanaged install ${version}\t${reason}\n`,
		);
	for (const component of Object.keys(managedComponents)) {
		let version;
		try {
			const offer = await channels.newest(component);
			if (!offer) {
				console.warn(`${component}: no offer for ${process.platform}`);
				continue;
			}
			version = offer.version;
			if (!validAgentVersion(component, version))
				throw new Error(`Invalid component version: ${version}`);
			let mismatches;
			await install(component, version, (facts) => {
				mismatches = facts;
			});
			if (!mismatches) throw new Error("No initialize facts reported");
			if (mismatches.length) {
				const note = mismatches.join("; ");
				rows.push([component, version, "fail", note]);
				report(component, version, note);
				console.error(component, version, note);
				process.exitCode = 1;
				continue;
			}
			rows.push([component, version, "pass", ""]);
			console.log(`${component} ${version}: passed product qualification`);
		} catch (error) {
			console.error(component, version, error);
			// The installer also reports timeouts and runner errors as version or qualification failures.
			const known = validAgentVersion(component, version);
			if (known) rows.push([component, version, "unrated", ""]);
			report(component, known ? version : "newest", reasonOf(error));
			process.exitCode = 1;
		}
	}
	if (!rows.length)
		throw new Error("No managed component produced a probe result");
	writeFileSync(file, rows.map((row) => row.join("\t")).join("\n") + "\n");
	appendFileSync(failures, finished("managed install"));
}

const [component, requested, failures] = process.argv.slice(2);
if (component === "--all") await probeAll(requested, failures);
else {
	const version =
		requested === "--candidate"
			? agentPins().find((pin) => pin.agent === component)?.cli.version
			: requested;
	if (
		!Object.hasOwn(managedComponents, component) ||
		!validAgentVersion(component, version)
	)
		throw new Error("Expected a managed component and version");
	const bins = await install(component, version);
	const bin = bins.join(delimiter);
	if (requested === "--candidate") {
		appendFileSync(process.env.GITHUB_PATH, bins.join("\n") + "\n");
		appendFileSync(process.env.GITHUB_ENV, `MANAGED_AGENT_BIN=${bin}\n`);
	}
	console.log(bin);
}
