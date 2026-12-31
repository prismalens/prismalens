// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

export interface CreateIntegrationDto {
	templateId: string;

	label: string;

	clientId?: string;

	clientSecret?: string;

	scopes?: string[];

	callbackUrl?: string;
}

export interface CreateConnectionDto {
	integrationId: string;

	label: string;

	credentials: Record<string, string>;

	connectionConfig?: Record<string, string>;
}
