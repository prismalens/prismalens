// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Preload: a request with `x-hold-answer` runs, and its answer never leaves; the parent hears "held". */
import http from "node:http";

const { emit } = http.Server.prototype;
http.Server.prototype.emit = function (event, ...args) {
	const [req, res] = args;
	if (event === "request" && req.headers["x-hold-answer"] !== undefined) {
		// Own properties, so whatever wraps the response later wraps these.
		res.write = () => true;
		res.end = () => {
			process.send?.("held");
			return res;
		};
	}
	return emit.call(this, event, ...args);
};
