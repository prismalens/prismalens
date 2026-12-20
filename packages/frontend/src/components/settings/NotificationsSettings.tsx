// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

"use client";

import { settingOf } from "@/components/kit/registry";
import { SettingGroup } from "@/components/shared/SettingRow";
import { NotifyChoices } from "./NotifyChoices";

export function NotificationsSettings() {
	return (
		<>
			<NotifyChoices />
			<SettingGroup
				title={settingOf("notifications.limits").label}
				testId={settingOf("notifications.limits").anchor}
			>
				<ul
					className="flex list-disc flex-col gap-1.5 pl-5 text-body text-text-2"
					data-testid="notify-limits-list"
				>
					{NOTIFY_FACTS.map((fact) => (
						<li key={fact}>{fact}</li>
					))}
				</ul>
			</SettingGroup>
		</>
	);
}

/** What the page promises, stated once (#1101 cat 4 item 8): the browser's limits and what goes out. */
const NOTIFY_FACTS = [
	"An open tab can show notifications and play sounds directly in your browser.",
	"Browsers allow notifications only over HTTPS or on localhost, and an iPhone only after Add to Home Screen.",
	"If you enable phone push under Devices, the push service carries the event type and IDs. Your phone fetches the text from this instance.",
] as const;
