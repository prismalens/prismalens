// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

export { DEVICE_COOKIE_PREFIX, deviceCookieName } from "./device-cookie.js";
export { deviceKeyFor, deviceKeyMatches } from "./device-key.js";
export {
	ACCESS_SCOPE,
	authenticateDevice,
	authenticateDeviceToken,
	buildPairingUrl,
	type CreatedPairingLink,
	claimOperatorLink,
	createPairingLink,
	DEVICE_SCOPES,
	type DevicePairedListener,
	type DeviceRecord,
	type DeviceScope,
	deviceNameFor,
	findOperatorLink,
	generateToken,
	hashToken,
	OPERATE_SCOPE,
	OPERATOR_SCOPES,
	onDevicePaired,
	PAIRING_LINK_TTL_MS,
	PAIRING_PATH,
	PairingError,
	type PairingErrorReason,
	type PairingLinkRecord,
	type PairingStore,
	prismaPairingStore,
	READ_SCOPE,
	type RedeemedDevice,
	redeemPairingLink,
	STARTUP_LINK_LABEL,
} from "./pairing.js";
export { terminalKeyFor, terminalKeyMatches } from "./terminal-key.js";
export {
	createPairingLinkInWorkspace,
	createStartupLinkInWorkspace,
	WorkspaceError,
} from "./workspace.js";
