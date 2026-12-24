// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { HarnessStatus, Preview } from "@prismalens/contracts";
import {
	AccountButtons,
	UpdateAllButton,
	UpdateButton,
} from "@/components/settings/AgentLines";
import { CheckAllButton, CheckTimes } from "@/components/settings/agent-checks";
import { ThreadTitleOptions } from "@/components/settings/ModelsSettings";
import { PreviewsView } from "@/components/settings/PreviewsView";
import { SettingsResults } from "@/components/settings/SettingsSearch";
import { Keys } from "@/components/settings/ShortcutsSettings";
import { Pool } from "@/components/shared/Row";
import { SettingGroup, SettingRow } from "@/components/shared/SettingRow";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import type { GallerySection } from "./gallery";
import { agentsGallery } from "./gallery.agents";
import { appsGallery } from "./gallery.apps";
import { projectsGallery } from "./gallery.projects";

/** An installed agent a release behind, with its own sign-out and account lines (#1180). */
const behind = (id: string, label: string, command: string): HarnessStatus =>
	({
		id,
		label,
		binary: id,
		installed: true,
		versionVsTested: "older",
		newerRelease: null,
		update: { command },
		signOut: { command: `${id} logout` },
		switchAccount: { command: `${id} login` },
	}) as HarnessStatus;
const codex = behind("codex", "Codex", "npm i -g @openai/codex@latest");
const claude = behind("claude-code", "Claude Code", "claude update");

const noop = () => {};

const checkedAgent = {
	id: "codex",
	label: "Codex",
	installed: true,
	off: false,
	checked: {
		at: new Date(Date.now() - 3 * 60_000).toISOString(),
		lastTry: {
			at: new Date(Date.now() - 60_000).toISOString(),
			outcome: "no-answer",
			detail: "no answer",
		},
	},
} as unknown as HarnessStatus;

const unfinished = (
	id: string,
	label: string,
	sentence: string,
	over: Partial<Preview> = {},
): Preview => ({
	id,
	label,
	sentence,
	on: false,
	problem: null,
	turnedOff: { says: "Nothing is lost.", stopsWork: false },
	issue: null,
	...over,
});

/** On, off, one that asks before it stops work, and a switch that couldn't be read. */
const PREVIEWS: Preview[] = [
	unfinished(
		"example-groups",
		"Groups",
		"Put threads in named groups in the sidebar.",
		{ on: true, issue: "https://github.com/prismalens/prismalens/issues" },
	),
	unfinished(
		"example-commands",
		"Commands that keep running after the agent's turn ends",
		"Let an agent leave a command running, such as a dev server, after its turn ends.",
		{
			on: true,
			turnedOff: {
				says: "Commands still running are stopped. Their output is kept.",
				stopsWork: true,
			},
		},
	),
	unfinished("example-off", "Queue", "Line up messages while an agent works."),
	unfinished("example-unread", "Jobs", "See and pause scheduled jobs.", {
		problem: "unreadable",
	}),
];

/** Settings states (#1101 cat 18): search, Reset, host-only, a dangerous row and a remap. */
export const settingsGallery: GallerySection[] = [
	{
		id: "settings-previews",
		title: "Previews: on, off, one that asks first, one that can't be read",
		render: () => (
			<PreviewsView previews={PREVIEWS} onChange={async () => {}} />
		),
	},
	{
		id: "settings-agent-checks",
		title: "Agents: Check all, the kept check's time and a newer failed try",
		render: () => (
			<div className="max-w-[42rem]">
				<SettingGroup
					title="Agents"
					actions={<CheckAllButton agents={[checkedAgent]} />}
				>
					<Pool>
						<CheckTimes agent={checkedAgent} />
					</Pool>
				</SettingGroup>
			</div>
		),
	},
	{
		id: "agent-detail-actions",
		title: "Agent page: Update when behind, Change account and Sign out",
		render: () => (
			<div className="flex max-w-[42rem] flex-wrap items-center gap-2">
				<UpdateButton agent={codex} />
				<AccountButtons agent={codex} />
				<UpdateButton
					agent={{
						...codex,
						update: { line: "Update it the way you installed it" },
					}}
				/>
			</div>
		),
	},
	{
		id: "agent-list-actions",
		title: "Agents list: Update all for two agents behind",
		render: () => (
			<div className="max-w-[42rem]">
				<UpdateAllButton agents={[claude, codex]} />
			</div>
		),
	},
	{
		id: "settings-thread-titles",
		title: "Models settings: Thread titles",
		render: () => (
			<div className="max-w-[42rem]">
				<ThreadTitleOptions />
			</div>
		),
	},
	{
		id: "settings-search",
		title: "Settings search: results for model",
		render: () => (
			<div className="max-w-[42rem]">
				<SettingsResults query="model" />
			</div>
		),
	},
	{
		id: "settings-rows",
		title: "Settings rows: changed with Reset, host-only, a stated risk",
		render: () => (
			<div className="max-w-[42rem]">
				<SettingGroup title="Agent-started threads">
					<Pool>
						<SettingRow
							label="Messages per pair"
							description="Between two threads in 24 hours; past it they stay unread"
							changed
							onReset={noop}
						>
							<Button variant="secondary" size="sm">
								4
							</Button>
						</SettingRow>
						<SettingRow
							label="A day"
							description="Thread starts and messages agents send in 24 hours"
							changed
							onReset={noop}
							locked="Only the computer running PrismaLens can change this."
						>
							<Button variant="secondary" size="sm" disabled>
								500
							</Button>
						</SettingRow>
						<SettingRow
							label="Keep the GitHub token"
							description={
								<>
									Only threads you start.{" "}
									<span className="text-warn">
										Risk: a run nobody watches can push and comment as you.
									</span>
								</>
							}
						>
							<Switch checked={false} aria-label="Keep the GitHub token" />
						</SettingRow>
					</Pool>
				</SettingGroup>
			</div>
		),
	},
	{
		id: "settings-shortcuts",
		title: "Keyboard shortcuts: default, remapped, recording, fixed",
		render: () => (
			<div className="max-w-[42rem]">
				<Pool>
					<SettingRow label="Search" description="Default">
						<Keys keys="Mod+K" />
						<Button variant="secondary" size="sm">
							Remap
						</Button>
					</SettingRow>
					<SettingRow
						label="New thread"
						description="Remapped"
						changed
						onReset={noop}
					>
						<Keys keys="Mod+Shift+N" />
						<Button variant="secondary" size="sm">
							Remap
						</Button>
					</SettingRow>
					<SettingRow
						label="Go to Home"
						description="Press the new keys. Esc cancels."
						below={
							<p className="text-meta text-danger" role="alert">
								Alt+H already does Go to Home. Try another key.
							</p>
						}
					>
						<Keys keys="Alt+H" />
						<Button variant="secondary" size="sm" aria-pressed>
							Recording
						</Button>
					</SettingRow>
					<SettingRow
						label="Send, at the agent's next pause"
						description="Fixed: it belongs to the box or list it works in"
					>
						<Keys keys="Enter" />
					</SettingRow>
				</Pool>
			</div>
		),
	},
	...projectsGallery,
	...agentsGallery,
	...appsGallery,
];
