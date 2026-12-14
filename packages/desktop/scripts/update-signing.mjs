// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	derivePublicKeyPem,
	parseUpdateManifestYaml,
	resignUpdateManifest,
} from "builder-util";

export function signFeed(text, privateKeys) {
	const file = "update manifest";
	return resignUpdateManifest(
		parseUpdateManifestYaml(text, file),
		privateKeys,
		file,
	).content;
}

export function trustKeys(privateKeys) {
	return privateKeys.map(derivePublicKeyPem);
}

// AppImage regenerates app-update.yml after afterPack, so both writers need the same keys.
export default function beforePack({ packager }) {
	const keys = JSON.parse(process.env.PRISMALENS_UPDATE_PUBLIC_KEYS);
	const { publish } = packager.config;
	for (const provider of Array.isArray(publish) ? publish : [publish]) {
		provider.updateManifestPublicKeys = keys;
	}
}
