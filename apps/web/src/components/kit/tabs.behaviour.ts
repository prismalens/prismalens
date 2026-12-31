// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

export const tabs = define.behaviour({
	id: "tabs",
	class: "composite",
	label: "A row of tabs: one tab stop, arrows move and select",
	owner: { module: "src/components/kit/Tabs.tsx", export: "Tabs" },
	standard: ["https://www.w3.org/WAI/ARIA/apg/patterns/tabs/"],
	rows: ["one-tab-stop", "arrow-next", "arrow-prev", "wrap", "home", "end"],
	states: { default: "tabs", phone: "tabs" },
	keywords: ["tabs", "tablist", "tab", "switch", "filter"],
});
