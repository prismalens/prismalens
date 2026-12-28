// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { PanelSearch } from "./panel-model";
import type { TabRef } from "./panel-places";

/** A sub-agent's place in the URL, which the thread page opens. */
const SUBAGENT = "sub-agent:";
const subagentOf = (search: PanelSearch): string | null =>
	search.panel === "sub-agents" && search.section?.startsWith(SUBAGENT)
		? search.section.slice(SUBAGENT.length)
		: null;

const PULL = "pull-requests:";

/** The tabs a panel state shows, the top one first. */
export function tabsOf(search: PanelSearch): TabRef[] {
	const { panel, split, section, path, page, command } = search;
	const top = ((): TabRef | null => {
		if (!panel || panel === "new") return null;
		if (panel === "files" && path) return { type: "file", key: path };
		if (panel === "page") return page ? { type: "page", key: page } : null;
		if (panel === "command")
			return command ? { type: "command", key: command } : null;
		const agent = subagentOf(search);
		if (agent) return { type: "sub-agent", key: agent };
		if (panel === "pull-requests" && section?.startsWith(PULL))
			return { type: "pull-request", key: section.slice(PULL.length) };
		return { type: panel };
	})();
	const under: TabRef | null =
		!top || !split || split === "new" ? null : { type: split };
	return [top, under].filter((t): t is TabRef => !!t);
}
