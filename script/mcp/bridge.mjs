import { randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { WebSocketServer } from "ws";

// One local MCP client pairs with one workbench tab. Reconnecting a tab never
// replays a command whose outcome may already have been committed.
export async function createBridge(origin, transfer) {
	const secret = randomBytes(32).toString("hex");
	const pending = new Map();
	const sockets = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 * 1024 });
	let peer;
	let target;
	const server = createServer((req, res) => {
		if (req.headers.origin !== origin || req.headers.host !== address || !transfer) {
			res.writeHead(403).end();
			return;
		}
		res.setHeader("Access-Control-Allow-Origin", origin);
		res.setHeader("Cache-Control", "no-store");
		transfer(req, res).catch(() => {
			if (!res.headersSent) res.writeHead(500);
			res.end();
		});
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	const port = server.address().port;
	const address = "127.0.0.1:" + port;
	server.on("upgrade", (req, socket, head) => {
		if (req.headers.origin !== origin || req.headers.host !== address || req.url !== "/editor" ||
			req.headers["sec-websocket-protocol"] !== "opencut." + secret || peer) {
			socket.destroy();
			return;
		}
		sockets.handleUpgrade(req, socket, head, (ws) => {
			peer = ws;
			ws.on("error", () => ws.terminate());
			ws.on("message", (data) => {
				let reply;
				try { reply = JSON.parse(data.toString()); } catch { ws.terminate(); return; }
				if (reply?.type === "ready") {
					target = { projectId: reply.projectId ?? null, chatId: reply.chatId ?? null };
					return;
				}
				const call = pending.get(reply?.id);
				if (call) call.finish(reply.error, reply.value);
			});
			ws.on("close", () => {
				peer = target = undefined;
				for (const call of pending.values()) call.finish("编辑器已离线。写入结果未知，请先读回工程或查询原任务。");
			});
		});
	});
	return {
		code: port + "." + secret,
		base: "http://" + address,
		get target() { return target; },
		call(name, args, signal, timeout = 60_000) {
			return new Promise((resolve, reject) => {
				signal?.throwIfAborted();
				if (!target || peer?.readyState !== 1) throw new Error("请先用 connection_info 连接本地 OpenCut。");
				const id = randomUUID();
				const cancel = () => {
					if (peer?.readyState === 1) peer.send(JSON.stringify({ cancel: id }));
					finish("请求已中断，请核对原任务和实际写入结果。");
				};
				const timer = setTimeout(cancel, timeout);
				function finish(error, value) {
					pending.delete(id);
					clearTimeout(timer);
					signal?.removeEventListener("abort", cancel);
					if (error) reject(new Error(String(error)));
					else resolve(value);
				}
				signal?.addEventListener("abort", cancel, { once: true });
				pending.set(id, { finish });
				peer.send(JSON.stringify({ id, name, args }), (error) => {
					if (error) finish(error.message);
				});
			});
		},
		close() {
			peer?.terminate();
			sockets.close();
			server.close();
			server.closeAllConnections();
		},
	};
}
