// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Settings, Notifications (#1101 category 4): how threads reach the operator in
 * the app and the OS. The choices are the operator's, on every device; the browser
 * permission is this browser's own.
 */
import {
	NOTICE_POLICIES,
	type NoticePolicy,
	type NotifyPrefs,
	noticeGroups,
} from "@prismalens/contracts";
import { useId, useState } from "react";
import { Help } from "@/components/kit/Help";
import { Mark } from "@/components/kit/Mark";
import { settingOf } from "@/components/kit/registry";
import { MutationError } from "@/components/shared/MutationError";
import { Pool } from "@/components/shared/Row";
import { SettingGroup, SettingRow } from "@/components/shared/SettingRow";
import { Button } from "@/components/ui/button";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import {
	type PermissionState,
	permissionWords,
	useNotificationPermission,
} from "@/lib/attention/permission";
import { playNeedsYou } from "@/lib/attention/sound";
import {
	useNotifyPrefs,
	useSetNotifyPrefs,
} from "@/lib/attention/use-attention";

const POLICY_WORD: Record<NoticePolicy, string> = {
	off: "Off",
	background: "In the background",
	always: "Always",
};

const NOTIFY_STAYS =
	"Your browser shows them; no outside service carries them.";

export function NotifyChoices() {
	const prefs = useNotifyPrefs();
	const save = useSetNotifyPrefs();
	const [permission, request] = useNotificationPermission();
	return (
		<>
			<NotifyChoicesView
				prefs={prefs}
				onChange={(p) => {
					if (!save.isPending) save.mutate(p);
				}}
				saving={save.isPending}
				permission={permission}
				onAllow={() => void request()}
			/>
			<MutationError error={save.error} className="mt-2" />
		</>
	);
}

/** The page from its inputs, for the gallery and tests. */
export function NotifyChoicesView({
	prefs,
	onChange,
	saving,
	permission,
	onAllow,
}: {
	prefs: NotifyPrefs;
	onChange: (p: NotifyPrefs) => void;
	saving?: boolean;
	permission: PermissionState;
	onAllow: () => void;
}) {
	const groups = noticeGroups(prefs);
	const setting = settingOf("notifications.threads");
	const ids = {
		needs: useId(),
		finished: useId(),
		failed: useId(),
		sound: useId(),
	};
	const perm = permissionWords(permission);
	const [tested, setTested] = useState<string | null>(null);
	const sends = prefs.mode === "notifications" || prefs.mode === "both";
	const sounds = prefs.mode === "sound" || prefs.mode === "both";
	const test = () => {
		if (sounds) playNeedsYou();
		if (!sends) {
			setTested(sounds ? "Played the sound." : "Notifications are off.");
			return;
		}
		if (permission !== "granted") {
			setTested("Allow notifications first.");
			return;
		}
		try {
			new Notification("Test from PrismaLens", {
				body: "Threads that need you will look like this.",
				tag: "prismalens-test",
				silent: true,
				icon: "/favicon.svg",
			});
			setTested("Sent. Check your screen.");
		} catch {
			setTested("This browser refused it.");
		}
	};
	return (
		<SettingGroup title="Notifications" testId="notify-choices">
			<Pool>
				<SettingRow
					testId={setting.anchor}
					label={
						<span className="flex items-center gap-1">
							{setting.label}
							<Help
								about={setting.label}
								text="Choose Always to see requests while working in another thread."
							/>
						</span>
					}
				>
					<Select
						value={groups.threads}
						onValueChange={(value) => {
							const policy = NOTICE_POLICIES.find((p) => p === value);
							if (!policy || saving) return;
							onChange({
								...prefs,
								mode: prefs.mode === "off" ? "notifications" : prefs.mode,
								groups: { ...groups, threads: policy },
							});
						}}
					>
						<SelectTrigger
							aria-label={setting.label}
							data-testid="notify-threads-select"
							aria-disabled={saving}
						>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							{NOTICE_POLICIES.map((policy) => (
								<SelectItem key={policy} value={policy}>
									{POLICY_WORD[policy]}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				</SettingRow>
				<SettingRow
					label={
						<span className="flex items-center gap-1">
							<label htmlFor={ids.needs}>A thread needs you</label>
							<Help
								about="A thread needs you"
								text="An approval, a question, a limit or a blocked agent."
								more="Only approvals and questions can play a sound."
							/>
						</span>
					}
				>
					<Switch
						aria-disabled={saving}
						id={ids.needs}
						checked={prefs.events.needsYou}
						onCheckedChange={(on) =>
							onChange({ ...prefs, events: { ...prefs.events, needsYou: on } })
						}
						data-testid="notify-needs-you"
					/>
				</SettingRow>
				<SettingRow
					label={
						<span className="flex items-center gap-1">
							<label htmlFor={ids.finished}>A thread finished</label>
							<Help
								about="A thread finished"
								text="Only threads you started or chose to watch."
								more="A child thread's finish counts toward its parent."
							/>
						</span>
					}
				>
					<Switch
						aria-disabled={saving}
						id={ids.finished}
						checked={prefs.events.finished}
						onCheckedChange={(on) =>
							onChange({ ...prefs, events: { ...prefs.events, finished: on } })
						}
						data-testid="notify-finished"
					/>
				</SettingRow>
				<SettingRow label={<label htmlFor={ids.failed}>A thread failed</label>}>
					<Switch
						aria-disabled={saving}
						id={ids.failed}
						checked={prefs.events.failed}
						onCheckedChange={(on) =>
							onChange({ ...prefs, events: { ...prefs.events, failed: on } })
						}
						data-testid="notify-failed"
					/>
				</SettingRow>
				<SettingRow
					label={
						<span className="flex items-center gap-1">
							<label htmlFor={ids.sound}>Sound</label>
							<Help
								about="Sound"
								text="Only when a thread needs your answer in the background."
							/>
						</span>
					}
				>
					<Switch
						aria-disabled={saving}
						id={ids.sound}
						data-testid="notify-sound"
						checked={sounds}
						disabled={groups.threads === "off"}
						onCheckedChange={(on) =>
							onChange({
								...prefs,
								mode: on
									? "both"
									: prefs.mode === "sound"
										? "off"
										: "notifications",
							})
						}
					/>
				</SettingRow>
				<SettingRow
					label={
						<span className="flex items-center gap-1">
							This browser
							<Help about="This browser" text={perm.hint} more={NOTIFY_STAYS} />
						</span>
					}
					// What stops notifications here is a live state, so it stays on the row (#1101 cat 4 item 8).
					description={
						permission === "granted" ? undefined : (
							<span data-testid="notify-permission-why">{perm.hint}</span>
						)
					}
					wholeDescription
					testId="notify-permission"
				>
					<span className="flex items-center gap-2">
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
					</span>
				</SettingRow>
				<SettingRow
					label="Send a test"
					description={tested && <span role="status">{tested}</span>}
				>
					<Button
						variant="secondary"
						size="sm"
						onClick={test}
						disabled={groups.threads === "off"}
						data-testid="notify-test"
					>
						Test
					</Button>
				</SettingRow>
			</Pool>
		</SettingGroup>
	);
}
