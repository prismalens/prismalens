// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { allSettings } from "@/components/kit/registry";
import { Empty } from "@/components/shared/State";
import type { SettingDef } from "@/registry/kinds/setting";
import { SETTINGS_SECTIONS, type SettingsTab } from "../settings-sections";
import { PANELS } from "./panels";
import { SettingField } from "./SettingField";
import {
	appliesHere,
	holdsValue,
	type SettingEntry,
	useChangedSettings,
} from "./setting-form";
import { reachWord } from "./setting-words";

/** A panel draws some values itself; those get no row of their own beside it. */
const drawnByPanel = (s: SettingDef): boolean =>
	holdsValue(s) && s.control?.kind === "panel";

/** One settings page, drawn from the registry: its groups in order, each with its entries. */
export function SettingsForm({
	tab,
	add,
}: {
	tab: SettingsTab;
	add?: boolean;
}) {
	const section = SETTINGS_SECTIONS.find((s) => s.tab === tab);
	const entries = allSettings()
		.filter((s) => s.page === tab && appliesHere(s) && !drawnByPanel(s))
		.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
	return (
		<div className="grid gap-8" data-testid={`settings-form-${tab}`}>
			{section?.groups.map((group) => {
				const inGroup = entries.filter((s) => s.group === group);
				if (!inGroup.length) return null;
				// A group a titled panel fills alone, or that repeats the page's name, needs no heading.
				const bare =
					group === section.label || inGroup.every((s) => PANELS[s.id]?.titled);
				const reach = bare ? undefined : sharedReach(inGroup);
				return (
					<FieldGroup
						key={group}
						title={bare ? undefined : group}
						reach={reach}
					>
						{inGroup.map((s) => {
							if (holdsValue(s))
								return <SettingField key={s.id} s={s} reach={!reach} />;
							const Draw = PANELS[s.id]?.Draw;
							return Draw ? <Draw key={s.id} add={add} /> : null;
						})}
					</FieldGroup>
				);
			})}
		</div>
	);
}

/** Where every setting of a group applies, when it is the same for two or more; else each row says it. */
function sharedReach(group: readonly SettingDef[]): string | undefined {
	const words = group.filter(holdsValue).map(reachWord);
	return words.length > 1 && new Set(words).size === 1 ? words[0] : undefined;
}

/** A heading over rows a hairline apart; no box. */
export function FieldGroup({
	title,
	reach,
	children,
}: {
	title?: string;
	/** Where all its settings apply, said once. */
	reach?: string;
	children: ReactNode;
}) {
	return (
		<section aria-label={title}>
			{title && (
				<div className="relative mb-1 flex flex-wrap items-baseline justify-between gap-x-4 pb-1.5 after:pointer-events-none after:absolute after:inset-x-0 after:bottom-0 after:h-px after:bg-hairline">
					<h3 className="text-title text-text-1">{title}</h3>
					{reach && (
						<span className="text-meta text-text-3" data-testid="group-reach">
							{reach}
						</span>
					)}
				</div>
			)}
			<div>{children}</div>
		</section>
	);
}

/** Every setting set away from its default, page by page, each with its Reset. */
export function ChangedSettings() {
	const changed = useChangedSettings();
	if (!changed.length)
		return (
			<Empty text="Everything is at its default" testId="settings-unchanged" />
		);
	return (
		<div className="grid gap-8" data-testid="settings-changed">
			{SETTINGS_SECTIONS.map((p) => {
				const here = changed.filter((s: SettingEntry) => s.page === p.tab);
				if (!here.length) return null;
				return (
					<section key={p.tab} aria-label={p.label}>
						<h3 className="mb-1 text-title">
							<Link
								to="/settings"
								search={{ tab: p.tab }}
								className="text-text-1 hover:underline"
							>
								{p.label}
							</Link>
						</h3>
						<div>
							{here.map((s) => (
								<SettingField key={s.id} s={s} />
							))}
						</div>
					</section>
				);
			})}
		</div>
	);
}
