// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { AuthGuard } from "../../host/access/auth.guard.js";
import { DeviceConnections } from "../../host/access/device-connections.js";
import { InstanceIdentity } from "../../host/access/instance-identity.js";
import { OperatorResolver } from "../../host/access/operator.resolver.js";
import { PairedHostsService } from "../../host/paired-hosts/paired-hosts.service.js";
import { PreviewsService } from "../../host/previews/previews.service.js";
import { PushService } from "../../host/push/push.service.js";
import { AboutService } from "../../host/settings/about.service.js";
import { DiagnosticsService } from "../../host/settings/diagnostics.service.js";
import { TelemetryService } from "../../host/telemetry/telemetry.service.js";
import { CredentialsService } from "../../integrations/api/crypto/credentials.service.js";
import { PrismaService } from "../../store/prisma/prisma.service.js";
import { InProcessEventBus } from "../../threads/dispatch/event-bus.js";
import { ImagesService } from "../../threads/images/images.service.js";
import type { HttpServerHost } from "../../transport/http/server-host.js";
import { TerminalService } from "../../transport/terminal/terminal.service.js";
import { AdmissionService } from "../lifecycle/admission.service.js";
import { RuntimeLifecycleService } from "../lifecycle/runtime-lifecycle.service.js";

/** What everything else stands on: the database, who may call, and what the machine offers. */
export function buildHost(http: HttpServerHost) {
	const prisma = new PrismaService();
	const bus = new InProcessEventBus();
	const credentials = new CredentialsService();
	const telemetry = new TelemetryService(prisma);
	const previews = new PreviewsService(prisma);
	const runtimeLifecycle = new RuntimeLifecycleService(prisma);
	const admission = new AdmissionService();
	const instanceIdentity = new InstanceIdentity();
	const operators = new OperatorResolver(prisma, instanceIdentity);
	const pairedHosts = new PairedHostsService(
		prisma,
		credentials,
		instanceIdentity,
		previews,
	);
	const guard = new AuthGuard(operators, previews);
	const deviceConnections = new DeviceConnections();
	const push = new PushService(prisma);
	const images = new ImagesService(prisma);
	const terminal = new TerminalService(operators, prisma, deviceConnections);
	const about = new AboutService();
	const diagnostics = new DiagnosticsService();
	return {
		http,
		prisma,
		bus,
		credentials,
		telemetry,
		previews,
		runtimeLifecycle,
		admission,
		instanceIdentity,
		operators,
		pairedHosts,
		guard,
		deviceConnections,
		push,
		images,
		terminal,
		about,
		diagnostics,
	};
}

export type Host = ReturnType<typeof buildHost>;
