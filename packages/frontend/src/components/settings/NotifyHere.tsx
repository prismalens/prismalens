// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { type NotifyPrefs, noticeGroups } from "@prismalens/contracts";
import { useState } from "react";
import { Help } from "@/components/kit/Help";
import { Mark } from "@/components/kit/Mark";
import { SettingRow } from "@/components/shared/SettingRow";
import { Button } from "@/components/ui/button";
import {
	type PermissionState,
	permissionWords,
	useNotificationPermission,
} from "@/lib/attention/permission";
import { playNeedsYou } from "@/lib/attention/sound";
import { useNotifyPrefs } from "@/lib/attention/use-attention";

/** This browser's own permission to notify, and a test of what would show. */
export function NotifyHere() {
	const [permission, request] = useNotificationPermission();
	return (
		<NotifyHereView
			prefs={useNotifyPrefs()}
			permission={permission}
			onAllow={() => void request()}
		/>
	);
}

/** The rows from their inputs, for the gallery and tests. */
export function NotifyHereView({
	prefs,
	permission,
	onAllow,
}: {
	prefs: NotifyPrefs;
	permission: PermissionState;
	onAllow: () => void;
}) {
	const [tested, setTested] = useState<string | null>(null);
	const sends = prefs.mode === "notifications" || prefs.mode === "both";
	const sounds = prefs.mode === "sound" || prefs.mode === "both";
	const perm = permissionWords(permission);
	const test = () => {
		if (sounds) playNeedsYou();
		if (!sends)
			return setTested(
				sounds ? "Played the sound" : "Notifications are off above",
			);
		if (permission !== "granted") return setTested("Allow notifications first");
		try {
			new Notification("Test from PrismaLens", {
				body: "Threads that need you will look like this.",
				tag: "prismalens-test",
				silent: true,
				icon: "/favicon.svg",
			});
			setTested("Sent. Check your screen");
		} catch {
			setTested("This browser refused it");
		}
	};
	return (
		<div id="notify-limits" className="scroll-mt-24">
			<SettingRow
				label={
					<span className="flex items-center gap-0.5">
						Permission
						<span className="-my-1 inline-flex">
							<Help about="Permission" text={NOTIFY_FACTS.join(" ")} />
						</span>
					</span>
				}
				// What stops notifications here is a live state, so it stays on the row (#1101 cat 4 item 8).
				description={
					permission === "granted" ? undefined : (
						<span data-testid="notify-permission-why">{perm.hint}</span>
					)
				}
				testId="notify-permission"
			>
				<Mark
					id="notify"
					state={permission}
					word={perm.word}
					testId="notify-permission-mark"
				/>
				{permission === "default" && (
					<Button
						variant="secondary"
						size="sm"
						onClick={onAllow}
						data-testid="notify-allow"
					>
						Allow
					</Button>
				)}
			</SettingRow>
			<SettingRow
				label="Send a test"
				description={tested && <span role="status">{tested}</span>}
				testId="notify-test-row"
			>
				<Button
					variant="secondary"
					size="sm"
					onClick={test}
					disabled={noticeGroups(prefs).threads === "off"}
					data-testid="notify-test"
				>
					Test
				</Button>
			</SettingRow>
		</div>
	);
}

/** What the page promises, once (#1101 cat 4 item 8): the browser's limits and what goes out. */
const NOTIFY_FACTS = [
	"Your browser shows them; no outside service carries them.",
	"Browsers allow them only over HTTPS or on localhost, and an iPhone only after Add to Home Screen.",
	"With phone push on, the push service carries the event type and IDs; the phone fetches the words from here.",
] as const;
