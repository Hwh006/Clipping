"use client";

import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { z } from "zod";
import type { EditorCore } from "@/core";
import { storageService } from "@/services/storage/service";
import { timelineRevision } from "@/lib/ad-timeline/receipt";

const command = z.strictObject({ id: z.uuid(), name: z.string(), args: z.record(z.string(), z.unknown()) });
const envelope = z.union([command, z.strictObject({ cancel: z.uuid() })]);
export type McpCall = z.infer<typeof command> & { signal: AbortSignal };
type Host = {
	editor: EditorCore;
	ready: boolean;
	busy?: boolean;
	hasDraft?: boolean;
	projectId?: string;
	chatId?: string;
	execute?: (call: McpCall) => Promise<unknown>;
};

const key = "opencut.mcp";
const pairing = /^([1-9]\d{0,4})\.([0-9a-f]{64})$/;

async function dispatch({ host, call, open }: { host: Host; call: McpCall; open: (id: string) => void }) {
	const { editor, projectId, chatId } = host;
	const { name, args, signal } = call;
	if (!host.ready) throw new Error("工作台正在初始化。");
	if (name === "project_list") {
		const projects = await storageService.loadAllProjectsMetadata();
		return { projects: projects.map(({ id, name, updatedAt }) => ({ projectId: id, name, updatedAt })), projectId, chatId };
	}
	if (name === "project_create") {
		const id = await editor.project.createNewProject({ name: String(args.name), activate: false });
		const stored = await storageService.loadProject({ id });
		if (stored?.project.metadata.id !== id) throw new Error("未读回新项目，请核对项目列表。");
		return { projectId: id, name: stored.project.metadata.name };
	}
	if (name === "project_open") {
		const id = String(args.projectId);
		if (id === projectId) return { projectId, chatId };
		if (host.hasDraft) throw new Error("当前对话有未发送的草稿，无法切换工程。");
		if (host.busy || editor.project.getExportState().isExporting) throw new Error("请先完成或暂停当前工作。");
		if (!(await storageService.loadProject({ id }))) throw new Error("找不到目标项目。");
		await editor.project.prepareExit();
		signal.throwIfAborted();
		open(id);
		return { projectId: id };
	}
	const active = editor.project.getActiveOrNull();
	if (!projectId || active?.metadata.id !== projectId || args.projectId !== projectId)
		throw new Error("目标不是当前打开的工程，请先核对 project_get_context 或调用 project_open。");
	if (args.chatId && chatId !== args.chatId) throw new Error("当前对话已切换，请先核对工程上下文。");
	if (name === "project_get_context") {
		const scene = editor.scenes.getActiveSceneOrNull();
		return { projectId, name: active.metadata.name, chatId, busy: host.busy, hasDraft: host.hasDraft, sceneId: scene?.id,
			revision: scene && timelineRevision(scene.tracks),
			scenes: editor.scenes.getScenes().map(({ id, name }) => ({ sceneId: id, name })) };
	}
	if (!host.execute) throw new Error("请先打开工程。");
	return host.execute(call);
}

async function discover(signal: AbortSignal, wait: boolean) {
	const response = await fetch("/api/mcp/editor", {
		method: "POST", cache: "no-store", redirect: "error",
		headers: { "x-opencut-mcp": wait ? "wait" : "discover" }, signal,
	});
	return response.status === 200 ? response.text() : "";
}

/** A managed browser belongs to its launcher. Ordinary tabs discover a local editor server. */
export function useMcpBridge(host: Host) {
	const router = useRouter();
	const latest = useRef(host);
	const active = useRef<WebSocket | null>(null);
	useEffect(() => { latest.current = host; });
	const identity = JSON.stringify({ type: "ready", projectId: host.projectId, chatId: host.chatId });
	const readyMessage = useRef(identity);
	useEffect(() => {
		readyMessage.current = identity;
		if (active.current?.readyState === WebSocket.OPEN) active.current.send(identity);
	}, [identity]);
	useEffect(() => {
		if (!host.ready || window !== window.top || location.protocol !== "http:" ||
			!["localhost", "127.0.0.1"].includes(location.hostname)) return;
		let managed: string | null = null;
		try {
			if (sessionStorage.getItem("opencut.mcp.managed") === "1")
				managed = sessionStorage.getItem(key) ?? "";
			else sessionStorage.removeItem(key); // Retire manual pairing codes.
		} catch { return; }
		const lifetime = new AbortController();
		let retry = 0;
		let discovering = false;
		let wait = false;
		const calls = new Map<string, AbortController>();
		const connect = async () => {
			if (lifetime.signal.aborted || discovering || active.current || (managed === null && document.hidden)) return;
			clearTimeout(retry);
			discovering = true;
			const code = managed ?? await discover(lifetime.signal, wait).catch(() => "");
			discovering = false;
			if (lifetime.signal.aborted || (managed === null && document.hidden)) return;
			const match = pairing.exec(code);
			if (!match || Number(match[1]) > 65535) {
				wait = true;
				if (managed === null) retry = window.setTimeout(connect, 1800);
				return;
			}
			wait = false;
			const ws = new WebSocket("ws://127.0.0.1:" + match[1] + "/editor", "opencut." + match[2]);
			active.current = ws;
			ws.onopen = () => {
				if (!lifetime.signal.aborted) ws.send(readyMessage.current);
			};
			ws.onmessage = async (event) => {
				if (lifetime.signal.aborted) return;
				let request;
				try { request = envelope.parse(JSON.parse(event.data)); }
				catch { ws.close(1008); return; }
				if ("cancel" in request) return calls.get(request.cancel)?.abort();
				const { id } = request;
				const controller = new AbortController();
				calls.set(id, controller);
				try {
					let destination: string | undefined;
					const value = await dispatch({ host: latest.current, call: { ...request, signal: controller.signal },
						open: target => { destination = target; } });
					if (ws.readyState !== WebSocket.OPEN) return;
					ws.send(JSON.stringify({ id, value }));
					if (destination) {
						const url = "/editor/" + encodeURIComponent(destination);
						if (window.clippingDesktop) await window.clippingDesktop.open(url);
						else router.push(url);
					}
				} catch (error) {
					if (ws.readyState === WebSocket.OPEN)
						ws.send(JSON.stringify({ id, error: error instanceof Error ? error.message : String(error) }));
				} finally {
					calls.delete(id);
				}
			};
			ws.onclose = () => {
				if (lifetime.signal.aborted) return;
				active.current = null;
				for (const controller of calls.values()) controller.abort();
				retry = window.setTimeout(connect, 400);
			};
		};
		document.addEventListener("visibilitychange", connect);
		void connect();
		return () => {
			lifetime.abort();
			document.removeEventListener("visibilitychange", connect);
			clearTimeout(retry);
			for (const controller of calls.values()) controller.abort();
			active.current?.close();
			active.current = null;
		};
	}, [host.ready, router]);
}
