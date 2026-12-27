// Where every tracked file under packages/ goes in the six-workspace layout.
// Longest prefix wins. A path with no rule stays.
const R = "apps/runtime";
const S = `${R}/src`;
const W = "packages/wire";
const P = "packages/@prismalens";
const API = "packages/api";
const mod = (name, to) => [`${API}/src/modules/${name}/`, `${S}/${to}/`];
const core = (name, to) => [`${API}/src/core/${name}`, `${S}/${to}`];

const config = `${P}/config`;
const portable = [
	"acp-mark-terms.json",
	"acp-marks.json",
	"acp-marks.ts",
	"acp-registry",
	"agent-compat",
	"code-hosts",
	"desktop-browser.ts",
	"harness.ts",
	"lazy-schema.ts",
	"mcp.ts",
	"previews.ts",
	"providers/",
].map((n) => [`${config}/src/${n}`, `${W}/src/config/${n}`]);

const kernel = [
	"closed.ts",
	"collect.ts",
	"guards.ts",
	"index.ts",
	"kind.ts",
	"label.ts",
	"label.test.ts",
	"kernel.test.ts",
	"manifest.ts",
	"ratchet.ts",
	"ratchet.test.ts",
].map((n) => [`${P}/registry/src/${n}`, `${W}/src/registry/${n}`]);

export const rules = [
	["packages/frontend/", "apps/web/"],
	["packages/desktop/", "apps/desktop/"],
	[`${P}/agent-host/`, "packages/agent-host/"],
	[`${P}/agent-adapters/`, "packages/agent-adapters/"],

	// wire: the leaf every side reads
	[`${P}/contracts/`, `${W}/`],
	...portable,
	[`${config}/src/utils/wsl`, `${W}/src/config/wsl`],
	[`${P}/providers/src/`, `${W}/src/providers/`],
	[`${P}/providers/stored-ids.tsv`, `${W}/stored-ids.tsv`],
	[`${P}/providers/registry.config.json`, `${W}/registry.config.json`],
	...kernel,

	["packages/@prismalens/registry/", "tools/registry/"],

	// runtime: host
	[`${config}/src/`, `${S}/host/config/`],
	[`${P}/auth/src/`, `${S}/host/auth/`],
	[`${P}/logger/src/`, `${S}/host/logger/`],
	core("auth/", "host/access/"),
	core("settings/", "host/settings/"),
	core("setup/", "host/setup/"),
	core("telemetry/", "host/telemetry/"),
	core("previews/", "host/previews/"),
	core("clock.ts", "host/clock.ts"),
	core("in-batches.ts", "host/in-batches.ts"),
	core("runs-in-flight.ts", "host/runs-in-flight.ts"),
	mod("push", "host/push"),
	mod("browser", "host/browser"),
	[`${API}/src/infrastructure/system-tools`, `${S}/host/system-tools`],

	// runtime: threads
	mod("threads", "threads"),
	mod("thread-runs", "threads/runs"),
	mod("thread-tree", "threads/tree"),
	mod("thread-tools", "threads/tools"),
	mod("asks", "threads/asks"),
	mod("composer", "threads/composer"),
	mod("attention", "threads/attention"),
	mod("images", "threads/images"),
	mod("references", "threads/references"),
	[`${API}/src/infrastructure/dispatch/`, `${S}/threads/dispatch/`],
	[`${API}/src/infrastructure/queue/`, `${S}/threads/queue/`],

	// runtime: projects, agents, automation, integrations
	mod("repositories", "projects/repositories"),
	mod("run-workspaces", "projects/run-workspaces"),
	[`${P}/engine/src/`, `${S}/agents/engine/`],
	core("harness/", "agents/harness/"),
	mod("usage", "agents/usage"),
	mod("schedules", "automation/schedules"),
	mod("cron", "automation/cron"),
	mod("wakes", "automation/wakes"),
	mod("integrations", "integrations/api"),
	[`${P}/integrations/src/`, `${S}/integrations/`],

	// runtime: store, transport, bootstrap
	[`${P}/database/prisma/`, `${P}/database/prisma/`], // the SQL ledger never moves
	[`${P}/database/src/`, `${S}/store/`],
	[`${P}/database/client`, `${S}/store/client`],
	[`${P}/database/index.ts`, `${S}/store/index.ts`],
	[`${P}/database/readonly.ts`, `${S}/store/readonly.ts`],
	[`${P}/database/prisma.config`, `${R}/prisma.config`],
	[`${P}/database/scripts/`, `${R}/scripts/db/`],
	[`${P}/engine/scripts/`, `${R}/scripts/engine/`],
	core("prisma/", "store/prisma/"),
	core("live/", "transport/live/"),
	core("throttle/", "transport/throttle/"),
	core("lifecycle/", "bootstrap/lifecycle/"),
	mod("gateway", "transport/gateway"),
	mod("openapi", "transport/openapi"),
	mod("terminal", "transport/terminal"),
	mod("tool-clients", "transport/tool-clients"),
	[`${API}/src/infrastructure/health/`, `${S}/transport/health/`],
	[`${API}/src/middlewares/`, `${S}/transport/middlewares/`],
	...[
		"main.ts",
		"app.module.ts",
		"app.controller.ts",
		"home-creator.ts",
		"run-warning.ts",
		"clean.ts",
		"agent-doctor",
		"http-shutdown",
		"security-attacks",
	].map((n) => [`${API}/src/${n}`, `${S}/bootstrap/${n}`]),
	[`${API}/src/`, `${S}/`],
	[`${API}/`, `${R}/`],

	// runtime: the CLI and the published package's files
	["packages/cli/src/", `${S}/`],
	["packages/cli/bin/", `${R}/bin/`],
	...[
		"package.json",
		"npm-shrinkwrap.json",
		"tsup.config.ts",
		"CHANGELOG.md",
		"LICENSE",
		"NOTICE",
		"README.md",
	].map((n) => [`packages/cli/${n}`, `${R}/${n}`]),
];

/** Per-package files the merged workspaces replace; they are deleted, not moved. */
export const dropped = [
	...["auth", "config", "database", "engine", "integrations", "logger"].flatMap(
		(n) => [`${P}/${n}/`],
	),
	`${P}/providers/`,
	"packages/cli/",
	"packages/api/README.md",
	"packages/api/package.json",
];

const sorted = [...rules].sort((a, b) => b[0].length - a[0].length);

/** The new path of a tracked file, or null when it is dropped. */
export function destination(file) {
	const rule = sorted.find(([from]) => file.startsWith(from));
	if (rule && rule[0] === "packages/cli/package.json") return rule[1];
	if (dropped.includes(file)) return null;
	if (rule) return rule[1] + file.slice(rule[0].length);
	if (dropped.some((d) => d.endsWith("/") && file.startsWith(d))) return null;
	return file;
}
