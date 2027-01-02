// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

"use no memo"; // Compiled, where links open is offered wrongly between desktop app and browser.

import { useState } from "react";
import { Read } from "@/components/kit/Read";
import { Confirm } from "@/components/shared/Confirm";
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
import { useOperator } from "@/hooks/use-operator";
import { settingOf } from "@/lib/actions/registry";
import {
	useBrowserSettings,
	useClearBrowser,
	useUpdateBrowserSettings,
} from "@/lib/api/hooks/use-browser-orpc";
import { useRead } from "@/lib/api/read";
import { desktopBridge } from "@/lib/desktop";
import { confirmed } from "@/lib/feedback";
import { browserLinks } from "./browser.settings";

const HOST_ONLY = "Only the computer running PrismaLens can change this.";

/** What Clear did. Without the desktop app's answer it can only speak for the server's browser. */
export function clearedWords(
	browsers: { desktop: boolean; web: boolean },
	desktop: boolean,
): string {
	if (browsers.desktop) return "Signed out of every site";
	// In the desktop app its own sign-ins are the ones meant: the confirm stays open to try again.
	if (desktop)
		throw new Error(
			"Only the server's browser was signed out. The desktop app's sign-ins are still there.",
		);
	return "Signed out of the server's browser";
}

/** Settings, Browser (#1411): who may use the browser beside a thread, and its sign-ins. */
export function BrowserSettings() {
	const { managesPairing: host } = useOperator();
	const settings = useRead("browser settings", useBrowserSettings());
	const update = useUpdateBrowserSettings();
	const clear = useClearBrowser();
	const [asking, setAsking] = useState(false);
	const desktop = !!desktopBridge();
	const locked = host ? undefined : HOST_ONLY;
	const agents = settingOf("agent.agentBrowser");
	const links = settingOf("browser.links");
	const sites = settingOf("browser.clear");
	return (
		<SettingGroup title="Browser" testId="browser-settings">
			<Pool>
				<Read
					read={settings}
					failed="Browser settings didn't load."
					empty={null}
				>
					{(data) => (
						<>
							<SettingRow
								label={<label htmlFor="agent-browser">{agents.label}</label>}
								description={agents.sentence}
								locked={locked}
								testId={agents.anchor}
							>
								<Switch
									id="agent-browser"
									checked={data.agentBrowser}
									disabled={update.isPending || !host}
									onCheckedChange={(agentBrowser) =>
										update.mutate({ agentBrowser })
									}
									data-testid="agent-browser"
								/>
							</SettingRow>
							{desktop && (
								<SettingRow
									label={links.label}
									description={links.sentence}
									locked={locked}
									testId={links.anchor}
								>
									<Select
										value={data.links}
										disabled={update.isPending || !host}
										onValueChange={(v) =>
											update.mutate({ links: v as "system" | "thread" })
										}
									>
										<SelectTrigger
											aria-label={links.label}
											data-testid="browser-links"
										>
											<SelectValue />
										</SelectTrigger>
										<SelectContent>
											{browserLinks.options?.map((o) => (
												<SelectItem key={o.value} value={o.value}>
													{o.label}
												</SelectItem>
											))}
										</SelectContent>
									</Select>
								</SettingRow>
							)}
						</>
					)}
				</Read>
				<SettingRow
					label={sites.label}
					description={sites.sentence}
					locked={locked}
					testId={sites.anchor}
				>
					<Button
						variant="danger"
						disabled={!host}
						onClick={() => setAsking(true)}
						data-testid="browser-clear"
					>
						Clear
					</Button>
				</SettingRow>
			</Pool>
			<Confirm
				open={asking}
				onOpenChange={setAsking}
				title="Clear browser sign-ins?"
				description="Every site in PrismaLens's browser is signed out and every browser tab closes, the agents' too. Your own browser is untouched."
				confirmLabel="Clear"
				onConfirm={async () => {
					const { browsers } = await clear.mutateAsync();
					confirmed({ what: clearedWords(browsers, desktop) });
				}}
				testId="browser-clear-confirm"
			/>
		</SettingGroup>
	);
}
