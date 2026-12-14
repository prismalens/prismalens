// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * What a click on an update offer (tray item, notification) acts on (#1239). An offer not found
 * just now is looked up again: the channel may have changed or the nightly been pruned since.
 * Kept out of main.ts so it can be tested without Electron.
 */

import type { UpdateChannel, updateActionFor } from "@prismalens/config";
import type { DownloadedUpdate, Update, UpdateCheck } from "./updates.js";

export type OfferIo = {
	/** A check on the channel saved now. */
	check: () => Promise<UpdateCheck>;
	/** The channel saved now. */
	channel: () => UpdateChannel;
	/** Replaces the tray's offer with a fresh answer. */
	publish: (update: Update | null) => void;
	/** Says why there is nothing to download. */
	showNoUpdate: (result: UpdateCheck) => Promise<void>;
};

/**
 * The update to open for a click on `found`, `null` to open the newest release page (no version
 * known), or `undefined` when there is nothing to open and the reason was shown. `checked` says
 * `found` comes from a check made just now.
 */
export async function offerToOpen(
	found: Update | null,
	checked: boolean,
	io: OfferIo,
): Promise<Update | null | undefined> {
	if (!found) return null;
	let fresh = found;
	// A channel switched while a check ran is checked again, a bounded number of times.
	for (let attempt = 0; attempt < 3; attempt++) {
		if (checked && attempt === 0 && fresh.channel === io.channel())
			return fresh;
		const again = await io.check();
		if (again.kind === "none") io.publish(null);
		if (again.kind !== "found") {
			await io.showNoUpdate(again);
			return undefined;
		}
		io.publish(again.update);
		fresh = again.update;
		if (fresh.channel === io.channel()) return fresh;
	}
	await io.showNoUpdate({ kind: "failed" });
	return undefined;
}

export async function openUpdateOffer(
	found: Update | null,
	checked: boolean,
	io: OfferIo & {
		action: (offer: Update | null) => ReturnType<typeof updateActionFor>;
		showSource: (label: string) => Promise<void>;
		showCommand: (command: string, offer: Update | null) => Promise<boolean>;
		copyCommand: (command: string) => void;
		openExternal: (url: string) => Promise<void>;
		downloadDmg?: (image: NonNullable<Update["dmg"]>) => Promise<void>;
	},
	after?: () => void,
): Promise<void> {
	const fresh = await offerToOpen(found, checked, io);
	if (fresh !== undefined) {
		const channel = io.channel();
		const action = io.action(fresh);
		if (action.kind === "source") await io.showSource(action.label);
		else if (action.kind === "command") {
			if (await io.showCommand(action.command, fresh)) {
				if (io.channel() === channel) io.copyCommand(action.command);
				else await openUpdateOffer(fresh, false, io);
			}
		} else if (fresh && fresh.channel !== io.channel())
			await openUpdateOffer(fresh, false, io);
		else if (fresh?.dmg && io.downloadDmg) await io.downloadDmg(fresh.dmg);
		else await io.openExternal(fresh?.url ?? action.url);
	}
	after?.();
}

export async function finishDownload(
	offer: Update,
	io: {
		isCurrent: () => boolean;
		publish: (offer: Update) => void;
		stage: (download: DownloadedUpdate) => void;
		showFailure?: (message: string, detail: string) => void;
	},
): Promise<void> {
	const download = await offer.download;
	if (!io.isCurrent()) return;
	if (download) {
		io.stage(download);
		return;
	}
	io.publish({
		version: offer.version,
		channel: offer.channel,
		url: offer.url,
	});
	io.showFailure?.(
		`Couldn't download PrismaLens ${offer.version}`,
		"Try Check for Updates again or open the release from the tray.",
	);
}
