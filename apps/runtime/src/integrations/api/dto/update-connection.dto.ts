// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

export interface UpdateIntegrationDto {
	label?: string;

	clientId?: string;

	clientSecret?: string;

	scopes?: string[];

	callbackUrl?: string;

	enabled?: boolean;
}

export interface UpdateConnectionDto {
	credentials?: Record<string, string>;

	connectionConfig?: Record<string, string>;

	status?: string;
}
