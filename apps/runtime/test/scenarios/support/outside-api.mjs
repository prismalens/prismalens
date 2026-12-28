// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The built API as its own process, apps' starts and sends asked for over IPC: no port serves them yet.
 * usage: fork(this, { env: { PRISMALENS_HOME, PRISMALENS_PORT } }), after `tsc -p tsconfig.build.json`.
 */
import { NestFactory } from "@nestjs/core";

const built = (path) =>
	import(new URL(`../../../dist/src/${path}`, import.meta.url).href);

const { OutsideAdmission } = await built(
	"transport/tool-clients/outside-admission.service.js",
);
const { prisma } = await built("store/index.js");
const { AdmissionService } = await built(
	"bootstrap/lifecycle/admission.service.js",
);

let app;
const create = NestFactory.createApplicationContext.bind(NestFactory);
NestFactory.createApplicationContext = async (...args) => {
	// Before the modules start, as their boot reads the switch.
	const key = "preview.connected-apps";
	await prisma.setting.upsert({
		where: { key },
		create: { key, value: "true", type: "boolean", category: "previews" },
		update: { value: "true" },
	});
	app = await create(...args);
	return app;
};

const ops = {
	drain: () => app.get(AdmissionService).drain(),
	start: (...args) => app.get(OutsideAdmission).start(...args),
	send: (...args) => app.get(OutsideAdmission).send(...args),
};
process.on("message", async (message) => {
	if (!message?.op) return;
	const { n, op, args } = message;
	try {
		process.send({ n, value: await ops[op](...args) });
	} catch (error) {
		process.send({ n, error: String(error?.stack ?? error) });
	}
});

await built("bootstrap/main.js");
