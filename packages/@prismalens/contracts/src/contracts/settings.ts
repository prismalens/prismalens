// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { z } from "zod";
import {
	AgentLoadoutInputSchema,
	AgentLoadoutSchema,
	ApproveSharedServerInputSchema,
	RevealSharedRowInputSchema,
	SetSharedMembershipInputSchema,
	SharedMcpDefSchema,
	SharedMcpServerViewSchema,
	SharedServerPreviewSchema,
	SharedSetSchema,
	SharedSourceSchema,
	UpdateSharedSetInputSchema,
} from "../schemas/agent-setup.js";
import {
	AboutSchema,
	AgentInstanceSchema,
	CheckHarnessInputSchema,
	CreateAgentInstanceInputSchema,
	DangerOperationResultSchema,
	DiagnosticsSchema,
	FactoryResetInputSchema,
	HarnessesResponseSchema,
	HarnessProbeResultSchema,
	HarnessSettingsSchema,
	InstallUpdateInputSchema,
	PersonSettingsSchema,
	QuitCheckSchema,
	ResetDataInputSchema,
	ShortcutRemapsSchema,
	TelemetrySettingsSchema,
	UpdateHarnessSettingsSchema,
	UpdateInstallStatusSchema,
	UpdatePrefsSchema,
	UpdateTelemetrySettingsSchema,
} from "../schemas/settings.js";
import {
	EditorsSchema,
	ThreadContextSettingsSchema,
} from "../schemas/thread-context.js";
import {
	AnswerNetworkInputSchema,
	SaveToolServerClientInputSchema,
	SaveToolServerKeyInputSchema,
	SetToolServerAgentsInputSchema,
	SignOutResultSchema,
	StartSignInInputSchema,
	StartSignInResultSchema,
	ToolServerNameInputSchema,
} from "../schemas/tool-server.js";
/**
 * Settings route contracts
 * LLM configuration, investigation policies, and danger zone operations
 */
import { HOST_BROWSER_ONLY, oc } from "./access.js";

export const settingsContract = {
	/**
	 * Version, install channel, update status and the upgrade/uninstall commands (#717)
	 * GET /settings/about
	 */
	about: {
		get: oc
			.route({
				method: "GET",
				path: "/settings/about",
				summary: "What this install is and whether a newer release is out",
				tags: ["settings"],
			})
			.output(AboutSchema),
		/**
		 * What `pl doctor` checks, run in the API. Host only (#932).
		 * GET /settings/about/diagnostics
		 */
		diagnostics: oc
			.route({
				method: "GET",
				path: "/settings/about/diagnostics",
				summary: "Run the doctor checks on this machine",
				tags: ["settings"],
			})
			.meta({ access: "owner", refusal: "Only the owner can run diagnostics." })
			.output(DiagnosticsSchema),
		/**
		 * Write `mark` to the log file and answer once the file holds it: whatever was
		 * logged before is on disk then. Host only (#1372).
		 * POST /settings/about/log-mark
		 */
		logMark: oc
			.route({
				method: "POST",
				path: "/settings/about/log-mark",
				summary: "Write a mark to the log and wait until it is on disk",
				tags: ["settings"],
			})
			.meta({ access: "owner", refusal: "Only the owner can mark the log." })
			.input(z.object({ mark: z.string().regex(/^[\w-]{1,64}$/) }))
			.output(z.object({ written: z.literal(true) })),
		/**
		 * Open this install's workspace folder in the host's file manager. Host only.
		 * POST /settings/about/open-folder
		 */
		openFolder: oc
			.route({
				method: "POST",
				path: "/settings/about/open-folder",
				summary: "Open the workspace folder in the file manager",
				tags: ["settings"],
			})
			.meta(HOST_BROWSER_ONLY)
			.output(z.object({ opened: z.boolean() })),
	},

	/** Check, install and the update preferences (#724, #1024 E). */
	update: {
		/**
		 * Check for a newer release now, ignoring the day-long cache
		 * POST /settings/update/check
		 */
		check: oc
			.route({
				method: "POST",
				path: "/settings/update/check",
				summary: "Check for a newer release now",
				tags: ["settings"],
			})
			.meta({
				access: "owner",
				refusal: "Only the owner can check for updates.",
			})
			.output(AboutSchema),
		/**
		 * Install the offered release into the installer's runtime folder and restart. Host only, idle only.
		 * POST /settings/update/install
		 */
		install: oc
			.route({
				method: "POST",
				path: "/settings/update/install",
				successStatus: 202,
				summary: "Install the newer release and restart",
				tags: ["settings"],
			})
			.meta({
				access: "owner",
				refusal: "Only the owner can install an update.",
			})
			.input(InstallUpdateInputSchema)
			.output(UpdateInstallStatusSchema),
		/**
		 * Take back Install when idle. Host only; refused once the held install has begun.
		 * POST /settings/update/install/cancel
		 */
		cancelHeld: oc
			.route({
				method: "POST",
				path: "/settings/update/install/cancel",
				summary: "Take back an install waiting for the running turns",
				tags: ["settings"],
			})
			.meta({
				access: "owner",
				refusal: "Only the owner can install an update.",
			})
			.output(UpdateInstallStatusSchema),
		/**
		 * Where an install stands
		 * GET /settings/update/status
		 */
		status: oc
			.route({
				method: "GET",
				path: "/settings/update/status",
				summary: "Where an update install stands",
				tags: ["settings"],
			})
			.output(UpdateInstallStatusSchema),
		/**
		 * Drain admission, then answer whether a run is live. Host only; the desktop asks once as it quits.
		 * POST /settings/update/quit-check
		 */
		quitCheck: oc
			.route({
				method: "POST",
				path: "/settings/update/quit-check",
				summary: "Stop new work and say whether a run is live",
				tags: ["settings"],
			})
			.meta({
				access: "owner",
				refusal: "Only the owner's app can ask before quitting.",
			})
			.output(QuitCheckSchema),
		/**
		 * Check for updates, and what to do when one is ready. Host only.
		 * PUT /settings/update
		 */
		prefs: oc
			.route({
				method: "PUT",
				path: "/settings/update",
				summary: "Set the update preferences",
				tags: ["settings"],
			})
			.meta({ access: "owner", refusal: "Only the owner can change updates." })
			.input(UpdatePrefsSchema)
			.output(AboutSchema),
	},

	telemetry: {
		/**
		 * Usage telemetry state (#673 w45)
		 * GET /settings/telemetry
		 */
		get: oc
			.route({
				method: "GET",
				path: "/settings/telemetry",
				summary: "Get the usage telemetry setting",
				tags: ["settings"],
			})
			.output(TelemetrySettingsSchema),

		/**
		 * Record the notice shown or dismissed, or flip the toggle
		 * PUT /settings/telemetry
		 */
		update: oc
			.route({
				method: "PUT",
				path: "/settings/telemetry",
				summary: "Turn usage telemetry on or off",
				tags: ["settings"],
			})
			.meta({
				access: "owner",
				refusal: "Only the owner can change usage data.",
			})
			.input(UpdateTelemetrySettingsSchema)
			.output(TelemetrySettingsSchema),
	},

	danger: {
		/**
		 * Reset all data (threads and their runs)
		 * POST /settings/danger/reset-data
		 */
		resetData: oc
			.route({
				method: "POST",
				path: "/settings/danger/reset-data",
				summary: "Reset all data (keeps services and settings)",
				tags: ["settings"],
			})
			.meta({ access: "owner", refusal: "Only the owner can reset data." })
			.input(ResetDataInputSchema)
			.output(DangerOperationResultSchema),

		/**
		 * Factory reset (delete everything)
		 * POST /settings/danger/factory-reset
		 */
		factoryReset: oc
			.route({
				method: "POST",
				path: "/settings/danger/factory-reset",
				summary: "Factory reset - delete all data and return to setup",
				tags: ["settings"],
			})
			.meta({
				access: "owner",
				refusal: "Only the owner can reset PrismaLens.",
			})
			.input(FactoryResetInputSchema)
			.output(DangerOperationResultSchema),
	},

	harnesses: {
		/**
		 * Get detected harnesses and the selection verdict
		 * GET /settings/harnesses
		 */
		getHarnesses: oc
			.route({
				method: "GET",
				path: "/settings/harnesses",
				summary: "Get detected harnesses and the selection verdict",
				tags: ["settings"],
			})
			// Keeps the check it ran.
			.meta({ access: "view" })
			.input(z.object({}))
			.output(HarnessesResponseSchema),
		/**
		 * The persisted harness choice and model
		 * GET /settings/harness
		 */
		getSettings: oc
			.route({
				method: "GET",
				path: "/settings/harness",
				summary: "Get the persisted harness choice",
				tags: ["settings"],
			})
			.input(z.object({}))
			.output(HarnessSettingsSchema),
		/**
		 * Persist the harness choice and model
		 * PATCH /settings/harness
		 */
		updateSettings: oc
			.route({
				method: "PATCH",
				path: "/settings/harness",
				summary: "Persist the harness choice and model",
				tags: ["settings"],
			})
			.meta({ access: "operate" })
			.input(UpdateHarnessSettingsSchema)
			.output(HarnessSettingsSchema),
		/**
		 * On-demand ACP handshake against one harness — the same probe `pl
		 * doctor` runs, behind a button rather than page load (#630).
		 * POST /settings/harness/check
		 */
		checkHarness: oc
			.route({
				method: "POST",
				path: "/settings/harness/check",
				summary:
					"Probe one harness with an ACP handshake (initialize + session/new, no prompt turn)",
				tags: ["settings"],
			})
			.meta({ access: "operate" })
			.input(CheckHarnessInputSchema)
			.output(HarnessProbeResultSchema),

		/**
		 * Check every installed agent that is on, one at a time; an agent with no safe check is not started (#1180).
		 * POST /settings/harness/check-all
		 */
		checkAllHarnesses: oc
			.route({
				method: "POST",
				path: "/settings/harness/check-all",
				summary: "Check every installed agent whose check runs isolated",
				tags: ["settings"],
			})
			.meta({ access: "operate" })
			.output(z.array(HarnessProbeResultSchema)),

		/**
		 * Create an isolated instance of an agent that supports one (#1398)
		 * POST /settings/agent-instances
		 */
		createInstance: oc
			.route({
				method: "POST",
				path: "/settings/agent-instances",
				summary: "Create an isolated agent instance with its own config home",
				tags: ["settings"],
			})
			.meta({ access: "owner" })
			.input(CreateAgentInstanceInputSchema)
			.output(AgentInstanceSchema),
	},

	/** The editors and terminals on this computer (#1024). */
	editors: {
		list: oc
			.route({
				method: "GET",
				path: "/settings/editors",
				summary:
					"List the editors and terminals PrismaLens can open a folder in",
				tags: ["settings"],
			})
			.output(EditorsSchema),
	},

	/** "Show pull request status" and "Open files in" (#1024). */
	threadContext: {
		get: oc
			.route({
				method: "GET",
				path: "/settings/thread-context",
				summary: "Read the pull request status and editor settings",
				tags: ["settings"],
			})
			.output(ThreadContextSettingsSchema),
		update: oc
			.route({
				method: "PUT",
				path: "/settings/thread-context",
				summary: "Change the pull request status and editor settings",
				tags: ["settings"],
			})
			.meta({
				access: "owner",
				refusal: "Only the owner can change these settings.",
			})
			.input(ThreadContextSettingsSchema)
			.output(ThreadContextSettingsSchema),
	},

	/** Keyboard remaps (#1101 cat 18), kept on the server so every device reads them. */
	shortcuts: {
		get: oc
			.route({
				method: "GET",
				path: "/settings/shortcuts",
				summary: "Read the keyboard remaps",
				tags: ["settings"],
			})
			.output(ShortcutRemapsSchema),
		update: oc
			.route({
				method: "PUT",
				path: "/settings/shortcuts",
				summary: "Replace the keyboard remaps",
				tags: ["settings"],
			})
			.meta({ access: "operate" })
			.input(ShortcutRemapsSchema)
			.output(ShortcutRemapsSchema),
	},

	/** Settings stored per person, not per browser: the browser keeps a cache (#1101 cat 12). */
	person: {
		get: oc
			.route({
				method: "GET",
				path: "/settings/person",
				summary: "Read the person's settings that follow them across devices",
				tags: ["settings"],
			})
			.output(PersonSettingsSchema),
		update: oc
			.route({
				method: "PUT",
				path: "/settings/person",
				summary:
					"Replace the person's settings that follow them across devices",
				tags: ["settings"],
			})
			.meta({ access: "view" })
			.input(PersonSettingsSchema)
			.output(PersonSettingsSchema),
	},
	/** The MCP servers on the Tools page, one at a time; a refusal's `data` is `ToolServerRefusalSchema`. */
	toolServers: {
		setAgents: oc
			.route({
				method: "PUT",
				path: "/settings/tool-servers/agents",
				summary: "Pick the agents one shared MCP server goes to",
				tags: ["settings"],
			})
			.meta({ access: "owner" })
			.input(SetToolServerAgentsInputSchema)
			.output(SharedMcpServerViewSchema),
		/** POST, so an argument that holds a key stays out of caches and logs of addresses. */
		definition: oc
			.route({
				method: "POST",
				path: "/settings/tool-servers/definition",
				summary:
					"The command or address one shared MCP server runs (this computer only)",
				tags: ["settings"],
			})
			.meta(HOST_BROWSER_ONLY)
			.input(ToolServerNameInputSchema)
			.output(SharedMcpDefSchema),
		saveKey: oc
			.route({
				method: "PUT",
				path: "/settings/tool-servers/key",
				summary: "Save a server's key, or values it already names",
				tags: ["settings"],
			})
			.meta({ access: "owner" })
			.input(SaveToolServerKeyInputSchema)
			.output(SharedMcpServerViewSchema),
		forgetKey: oc
			.route({
				method: "POST",
				path: "/settings/tool-servers/key/forget",
				summary: "Forget a server's key",
				tags: ["settings"],
			})
			.meta({ access: "owner" })
			.input(ToolServerNameInputSchema)
			.output(SharedMcpServerViewSchema),
		saveClient: oc
			.route({
				method: "PUT",
				path: "/settings/tool-servers/client",
				summary:
					"Save the person's own client for a server's sign-in, or forget it",
				tags: ["settings"],
			})
			.meta({ access: "owner" })
			.input(SaveToolServerClientInputSchema)
			.output(SharedMcpServerViewSchema),
		startSignIn: oc
			.route({
				method: "POST",
				path: "/settings/tool-servers/sign-in",
				summary: "Begin signing in: a link that works once, for a minute",
				tags: ["settings"],
			})
			.meta({ access: "owner" })
			.input(StartSignInInputSchema)
			.output(StartSignInResultSchema),
		cancelSignIn: oc
			.route({
				method: "POST",
				path: "/settings/tool-servers/sign-in/cancel",
				summary: "Forget a sign-in that has not come back",
				tags: ["settings"],
			})
			.meta({ access: "owner" })
			.input(ToolServerNameInputSchema)
			.output(SharedMcpServerViewSchema),
		signOut: oc
			.route({
				method: "POST",
				path: "/settings/tool-servers/sign-out",
				summary: "Sign out of a server, here and at the service",
				tags: ["settings"],
			})
			.meta({ access: "owner" })
			.input(ToolServerNameInputSchema)
			.output(SignOutResultSchema),
		answerNetwork: oc
			.route({
				method: "POST",
				path: "/settings/tool-servers/network",
				summary: "Allow or refuse one address inside the person's network",
				tags: ["settings"],
			})
			.meta({ access: "owner" })
			.input(AnswerNetworkInputSchema)
			.output(SharedMcpServerViewSchema),
	},
	/** What loads into each agent, and the one PrismaLens set beside its own (#1180 §3.1, §3.3). */
	agentSetup: {
		loadout: oc
			.route({
				method: "GET",
				path: "/settings/harness/loadout",
				summary:
					"What an agent loads for a project and profile: on disk, and as its last matching session reported",
				tags: ["settings"],
			})
			.input(AgentLoadoutInputSchema)
			.output(AgentLoadoutSchema),
		sharedSet: oc
			.route({
				method: "GET",
				path: "/settings/agents/shared-set",
				summary:
					"The PrismaLens set: instructions and a view of each shared server",
				tags: ["settings"],
			})
			.output(SharedSetSchema),
		updateSharedSet: oc
			.route({
				method: "PATCH",
				path: "/settings/agents/shared-set",
				summary:
					"Change the set's instructions, who gets them, or the first-run choice",
				tags: ["settings"],
			})
			.meta({ access: "owner" })
			.input(UpdateSharedSetInputSchema)
			.output(SharedSetSchema),
		approveSharedServer: oc
			.route({
				method: "PUT",
				path: "/settings/agents/shared-set/servers",
				summary:
					"Approve one shared MCP server whole: definition, values and recipients",
				tags: ["settings"],
			})
			.meta(HOST_BROWSER_ONLY)
			.input(ApproveSharedServerInputSchema)
			.output(SharedSetSchema),
		removeSharedServer: oc
			.route({
				method: "POST",
				path: "/settings/agents/shared-set/servers/remove",
				summary: "Remove one shared MCP server and its values",
				tags: ["settings"],
			})
			.meta({ access: "owner" })
			.input(z.object({ name: z.string().min(1).max(40) }))
			.output(SharedSetSchema),
		setSharedMembership: oc
			.route({
				method: "PUT",
				path: "/settings/agents/shared-set/member",
				summary:
					"Add an agent to, or take it out of, every shared server and the instructions",
				tags: ["settings"],
			})
			.meta({ access: "owner" })
			.input(SetSharedMembershipInputSchema)
			.output(SharedSetSchema),
		sharedSources: oc
			.route({
				method: "GET",
				path: "/settings/agents/shared-set/sources",
				summary:
					"User-scope MCP servers in installed agents' own config a share can start from",
				tags: ["settings"],
			})
			.output(
				z.array(
					SharedSourceSchema.extend({
						transport: z.enum(["stdio", "http", "sse"]).nullable(),
					}),
				),
			),
		previewSharedServer: oc
			.route({
				method: "POST",
				path: "/settings/agents/shared-set/preview",
				summary:
					"A source server with every argument and the URL path masked (this computer only)",
				tags: ["settings"],
			})
			.meta(HOST_BROWSER_ONLY)
			.input(SharedSourceSchema)
			.output(SharedServerPreviewSchema),
		revealSharedServerRow: oc
			.route({
				method: "POST",
				path: "/settings/agents/shared-set/reveal",
				summary:
					"One argument or the URL path of a source server (this computer only)",
				tags: ["settings"],
			})
			.meta(HOST_BROWSER_ONLY)
			.input(RevealSharedRowInputSchema)
			.output(z.object({ value: z.string() })),
	},
};
