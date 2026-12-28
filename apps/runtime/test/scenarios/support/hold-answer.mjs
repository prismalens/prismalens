// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Preload: a request with `x-hold-answer` runs, and its answer never leaves; the parent hears "held". */
import http from "node:http";

const { end } = http.ServerResponse.prototype;
http.ServerResponse.prototype.end = function (...args) {
	if (this.req.headers["x-hold-answer"] === undefined)
		return end.apply(this, args);
	process.send?.("held");
	return this;
};
