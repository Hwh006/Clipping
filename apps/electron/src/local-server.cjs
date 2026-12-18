// Runs under the bundled Node executable, outside Electron's ASAR archive.
// Authenticate at the HTTP boundary before Next reads even a large media body.
const http = require("node:http");
const path = require("node:path");
const { randomBytes } = require("node:crypto");
const key = randomBytes(32).toString("hex");
const createServer = http.createServer;
const host = "127.0.0.1:" + process.env.PORT;
process.once("disconnect", () => process.exit(0));
process.on("message", (message) => {
	if (message === "stop") process.exit(0);
});

// The standalone entry creates one HTTP server. Guard that listener only.
// No launch secret in arguments, URLs, disk files or inherited child environments.
http.createServer = function (listener) {
	if (typeof listener !== "function" || arguments.length !== 1) {
		throw new Error("Unexpected Next.js server signature");
	}
	http.createServer = createServer;
	const server = createServer((req, res) => {
		if (
			req.headers.host !== host ||
			req.headers["x-clipping-key"] !== key ||
			(req.headers.origin && req.headers.origin !== "http://" + host)
		) {
			res.writeHead(403).end();
			return;
		}
		delete req.headers["x-clipping-key"];
		res.setHeader("X-Frame-Options", "DENY");
		return listener(req, res);
	});
	server.prependListener("upgrade", (_req, socket) => socket.destroy());
	server.once("listening", () => process.send({ key }));
	return server;
};
require(path.join(process.cwd(), "server.js"));
