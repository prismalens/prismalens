// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Link } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import { allSettings } from "@/components/kit/registry";
import type { SettingResult } from "../settings-search";
import { SETTINGS_SECTIONS } from "../settings-sections";
import { Marked } from "./Marked";
import { SettingField } from "./SettingField";
import { holdsValue } from "./setting-form";

/** Search's rows: a setting as its own row, or a link to a list or a key. */
export function ResultRows({
	found,
	query,
}: {
	found: readonly SettingResult[];
	query: string;
}) {
	const byId = new Map(allSettings().map((s) => [s.id, s]));
	return found.map((r) => {
		const s = r.id ? byId.get(r.id) : undefined;
		const key = r.id ?? r.anchor ?? r.name;
		return (
			<div
				key={key}
				className="relative after:pointer-events-none after:absolute after:inset-x-0 after:top-0 after:h-px after:bg-hairline first:after:hidden"
				data-testid="settings-result"
			>
				{s && holdsValue(s) ? (
					<SettingField s={s} found={query} />
				) : (
					<Link
						to="/settings"
						search={{ tab: r.tab }}
						hash={r.anchor}
						className="flex min-h-[50px] items-center gap-3 py-[7px]"
					>
						<span className="min-w-0 flex-1">
							<span className="block text-body font-medium text-text-1">
								<Marked text={r.name} query={query} />
							</span>
							<span className="block text-meta text-text-3">
								{SETTINGS_SECTIONS.find((p) => p.tab === r.tab)?.label}
								{" · "}
								{r.sentence.replace(/\.$/, "")}
							</span>
						</span>
						<ChevronRight aria-hidden className="size-4 text-text-3" />
					</Link>
				)}
			</div>
		);
	});
}
