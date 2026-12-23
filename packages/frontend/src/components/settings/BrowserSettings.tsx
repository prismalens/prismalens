// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useState } from "react";
import { Read } from "@/components/kit/Read";
import { settingOf } from "@/components/kit/registry";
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
import { useToast } from "@/hooks/use-toast";
import {
	useBrowserSettings,
	useClearBrowser,
	useUpdateBrowserSettings,
} from "@/lib/api/hooks/use-browser-orpc";
import { useRead } from "@/lib/api/read";
import { desktopBridge } from "@/lib/desktop";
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

/** Signs PrismaLens's own browser out of every site. */
export function ClearBrowser() {
	const { managesPairing: host } = useOperator();
	const clear = useClearBrowser();
	const { toast } = useToast();
	const [asking, setAsking] = useState(false);
	const sites = settingOf("browser.clear");
	return (
		<>
			<SettingRow
				label={sites.label}
				description={sites.sentence}
				locked={host ? undefined : HOST_ONLY}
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
			<Confirm
				open={asking}
				onOpenChange={setAsking}
				title="Clear browser sign-ins?"
				description="Every site in PrismaLens's browser is signed out and every browser tab closes, the agents' too. Your own browser is untouched."
				confirmLabel="Clear"
				onConfirm={async () => {
					const { browsers } = await clear.mutateAsync();
					toast({ title: clearedWords(browsers, !!desktopBridge()) });
				}}
				testId="browser-clear-confirm"
			/>
		</>
	);
}
