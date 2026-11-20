"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
	ArrowUp,
	AtSign,
	Check,
	ChevronRight,
	CircleAlert,
	FileText,
	Film,
	History,
	LoaderCircle,
	MessageSquare,
	Camera,
	Paperclip,
	PanelRightClose,
	PanelRightOpen,
	Plus,
	Square,
	X,
} from "lucide-react";
import {
	ResizableHandle,
	ResizablePanel,
	ResizablePanelGroup,
} from "@/components/ui/resizable";
import { useContainerSize } from "@/hooks/use-container-size";
import { Button } from "@/components/ui/button";
import { useOverlayOpenChange } from "@/components/ui/use-overlay-open-change";
import type { AdCatalog, PendingAdBrief } from "@/lib/ad-script";
import type { PendingProjectChoice, ProjectReply } from "./project-chat";
import { loadProjectQueue } from "./project-queue";
import "./chat-sidebar.css";

type Role = "user" | "assistant";
interface ClipLink {
	label: string;
	url: string;
}
interface Reply extends ProjectReply {
	pendingBrief?: PendingAdBrief;
	taskId?: string;
	clips?: ClipLink[];
}
interface ChatImage {
	dataUrl: string;
	name: string;
}
type DraftFile =
	| { kind: "image"; name: string; dataUrl: string }
	| { kind: "script"; name: string; content: string };
interface ChatMessage extends Reply {
	sourceMessageId?: string;
	images?: ChatImage[];
	id: string;
	role: Role;
	state: "running" | "done" | "stopped" | "error";
}
interface Chat {
	id: string;
	projectId: string;
	updated: number;
	title: string;
	messages: ChatMessage[];
}
export interface ChatTurn {
	message: string;
	turns: { role: Role; text: string }[];
	signal: AbortSignal;
	chatId: string;
	linkedTaskId?: string;
	images?: { dataUrl: string }[];
	pendingBrief?: PendingAdBrief;
	messageId: string;
	choice?: { pending: PendingProjectChoice; projectId: string };
}
export interface ChatSidebarProps {
	projectId: string;
	engine: "local" | "codex";
	onEngine: (v: "local" | "codex") => void;
	busy: boolean;
	status: string;
	onStop: () => void;
	onSend: (turn: ChatTurn) => Promise<Reply>;
	onResume: (input: {
		sourceId: string;
		chatId: string;
		signal: AbortSignal;
	}) => Promise<Reply | undefined>;
	captureFrame?: () => Promise<string>;
	onOpenTask: (id?: string) => void;
	collapsed: boolean;
	onFold: (value: boolean) => void;
	catalog: AdCatalog;
}

// A read/modify/write in one IndexedDB transaction preserves replies when
// another tab adds a turn to the same project conversation.
let connection: Promise<IDBDatabase> | undefined;
function chatDb() {
	if (!connection)
		connection = new Promise<IDBDatabase>((resolve, reject) => {
			const request = indexedDB.open("opencut-ad-conversations", 1);
			request.onupgradeneeded = () =>
				request.result
					.createObjectStore("chats", { keyPath: "id" })
					.createIndex("project", "projectId");
			request.onsuccess = () => {
				const db = request.result;
				db.onversionchange = () => {
					db.close();
					connection = undefined;
				};
				resolve(db);
			};
			request.onerror = () => {
				connection = undefined;
				reject(request.error);
			};
		});
	return connection;
}
async function projectChats(projectId: string): Promise<Chat[]> {
	const db = await chatDb();
	return new Promise((resolve, reject) => {
		const request = db
			.transaction("chats")
			.objectStore("chats")
			.index("project")
			.getAll(projectId);
		request.onsuccess = () =>
			resolve((request.result as Chat[]).sort((a, b) => b.updated - a.updated));
		request.onerror = () => reject(request.error);
	});
}
async function changeChat(chat: Chat, edit: (c: Chat) => Chat): Promise<void> {
	const db = await chatDb();
	return new Promise((resolve, reject) => {
		const tx = db.transaction("chats", "readwrite"),
			store = tx.objectStore("chats");
		const request = store.get(chat.id);
		request.onsuccess = () => {
			const previous: Chat = request.result ?? chat;
			if (previous.projectId !== chat.projectId) {
				tx.abort();
				return;
			}
			store.put({ ...edit(previous), updated: Date.now() });
		};
		tx.oncomplete = () => resolve();
		tx.onabort = () =>
			reject(tx.error ?? new Error("对话保存失败，请检查浏览器可用空间。"));
	});
}
function emptyChat(projectId: string): Chat {
	return {
		id: crypto.randomUUID(),
		projectId,
		updated: Date.now(),
		title: "新对话",
		messages: [],
	};
}
function getPreference(key: string) {
	try {
		return localStorage.getItem(key);
	} catch {
		return null;
	}
}
function setPreference(key: string, value: string) {
	try {
		localStorage.setItem(key, value);
	} catch {
		/* Conversations live in IndexedDB. */
	}
}

async function thumbnail(blob: Blob): Promise<string> {
	if (blob.type !== "image/jpeg" && blob.type !== "image/png")
		throw new Error("参考图支持 JPEG 和 PNG。");
	const bitmap = await createImageBitmap(blob);
	try {
		const scale = Math.min(1, 960 / Math.max(bitmap.width, bitmap.height));
		const canvas = document.createElement("canvas");
		canvas.width = Math.max(1, Math.round(bitmap.width * scale));
		canvas.height = Math.max(1, Math.round(bitmap.height * scale));
		const ctx = canvas.getContext("2d");
		if (!ctx) throw new Error("浏览器无法处理这张参考图。");
		ctx.fillStyle = "#fff";
		ctx.fillRect(0, 0, canvas.width, canvas.height);
		ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
		return canvas.toDataURL("image/jpeg", 0.85);
	} finally {
		bitmap.close();
	}
}

export function ChatSidebar(props: ChatSidebarProps) {
	return <ProjectChat key={props.projectId} {...props} />;
}

function QueueRecovery({
	sourceId,
	chatId,
	disabled,
	onRecover,
}: {
	sourceId: string;
	chatId: string;
	disabled: boolean;
	onRecover: () => void;
}) {
	const [available, setAvailable] = useState(false);
	useEffect(() => {
		let active = true;
		void loadProjectQueue(sourceId)
			.then((queue) => {
				if (active) setAvailable(queue?.conversationId === chatId);
			})
			.catch(() => {});
		return () => {
			active = false;
		};
	}, [sourceId, chatId]);
	return available ? (
		<button
			type="button"
			className="ad-chat-card"
			disabled={disabled}
			onClick={onRecover}
		>
			恢复项目任务
		</button>
	) : null;
}

function ProjectChat({
	projectId,
	catalog,
	engine,
	onEngine,
	busy,
	status,
	onSend,
	onResume,
	onStop,
	onOpenTask,
	collapsed,
	onFold,
	captureFrame,
}: ChatSidebarProps) {
	const focusChat = useOverlayOpenChange({});
	const sidebarRef = useRef<HTMLElement>(null);
	const { height } = useContainerSize({ containerRef: sidebarRef });
	// Keep space for a line of text and the send controls when the timeline grows.
	const minComposer =
		height > 42 ? Math.min(65, Math.max(14, (94 / (height - 42)) * 100)) : 20;
	const [chats, setChats] = useState<Chat[]>([]);
	const [activeId, setActiveId] = useState("");
	const [loaded, setLoaded] = useState(false);
	const [blank, setBlank] = useState<Chat | null>(null);
	const [historyOpen, setHistoryOpen] = useState(false);
	const [references, setReferences] = useState(false);
	const [search, setSearch] = useState("");
	const [text, setText] = useState("");
	const [error, setError] = useState("");
	const [live, setLive] = useState("");
	const [media, setMedia] = useState<ClipLink | null>(null);
	const [files, setFiles] = useState<DraftFile[]>([]);
	const [loadingFiles, setLoadingFiles] = useState(false);
	const filePicker = useRef<HTMLInputElement>(null);
	const preparing = useRef(false);
	const controller = useRef<AbortController | null>(null);
	const channel = useRef<BroadcastChannel | null>(null);
	const alive = useRef(true);
	const call = useRef(0);
	const textarea = useRef<HTMLTextAreaElement>(null);
	const scroller = useRef<HTMLDivElement>(null);
	const pref = "opencut-ad-chat:" + projectId;
	const refresh = useCallback(async () => {
		const n = ++call.current;
		const next = await projectChats(projectId);
		if (alive.current && n === call.current) setChats(next);
		return next;
	}, [projectId]);
	useEffect(() => {
		alive.current = true;
		let canceled = false;
		const notify =
			typeof BroadcastChannel !== "undefined"
				? new BroadcastChannel(pref)
				: null;
		channel.current = notify;
		if (notify)
			notify.onmessage = () => {
				void refresh().catch((e) => setError(String(e)));
			};
		void refresh()
			.then((next) => {
				if (canceled) return;
				const last = getPreference(pref + ":active"),
					chat =
						next.find((c) => c.id === last) ?? next[0] ?? emptyChat(projectId);
				setBlank(chat);
				setActiveId(chat.id);
				setLoaded(true);
			})
			.catch((e) => {
				if (!canceled)
					setError(e instanceof Error ? e.message : "无法打开项目对话记录。");
			});
		return () => {
			canceled = true;
			alive.current = false;
			controller.current?.abort();
			channel.current = null;
			notify?.close();
		};
	}, [pref, projectId, refresh]);
	const current = chats.find((c) => c.id === activeId) ?? blank;
	const scriptMessage = current?.messages.findLast(
		(message) =>
			message.role === "assistant" &&
			message.state === "done" &&
			message.taskId,
	);
	const currentTaskId = scriptMessage?.taskId;
	const working = !!live || busy;
	useEffect(() => {
		const box = scroller.current;
		if (box) box.scrollTop = box.scrollHeight;
	}, [current?.messages.length, live, collapsed, activeId]);
	const save = async (chat: Chat, edit: (c: Chat) => Chat) => {
		await changeChat(chat, edit);
		channel.current?.postMessage(chat.id);
		if (alive.current) await refresh();
	};
	function activate(chat: Chat) {
		setFiles([]);
		setActiveId(chat.id);
		setBlank(chat);
		setPreference(pref + ":active", chat.id);
		setHistoryOpen(false);
		setReferences(false);
		setMedia(null);
		setError("");
		setText("");
	}
	function fold(value: boolean) {
		focusChat(false);
		onFold(value);
	}
	function addReference(value: string) {
		setText((s) => (s && !s.endsWith(" ") ? s + " " : s) + value + " ");
		setReferences(false);
		setSearch("");
		textarea.current?.focus();
	}
	const refs = useMemo(() => {
		const all = new Map<string, string>();
		for (const p of catalog.products)
			for (const s of p.skus)
				all.set(
					p.name + " · " + s.name,
					"@规格「" + p.name + " / " + s.name + "」",
				);
		for (const clip of catalog.clips) {
			all.set(clip.sourceName, "@原片「" + clip.sourceName + "」");
			for (const tag of clip.tags) all.set(tag, "@标签「" + tag + "」");
		}
		const needle = search.trim().toLowerCase();
		return Array.from(all)
			.filter(([label]) => label.toLowerCase().includes(needle))
			.slice(0, 24);
	}, [catalog, search]);
	async function attach(picked?: File[]) {
		if (preparing.current || controller.current) return;
		preparing.current = true;
		setLoadingFiles(true);
		setError("");
		try {
			const next = [...files];
			const addImage = async (name: string, blob: Blob) => {
				if (next.filter((f) => f.kind === "image").length >= 2)
					throw new Error("每条消息最多附两张参考图。");
				const dataUrl = await thumbnail(blob);
				const total = next.reduce(
					(n, f) => n + (f.kind === "image" ? f.dataUrl.length : 0),
					dataUrl.length,
				);
				if (total > 3 * 1024 * 1024)
					throw new Error("两张参考图压缩后总量超过 3 MiB，请减少图片。");
				next.push({ kind: "image", name, dataUrl });
			};
			if (picked) {
				for (const file of picked) {
					if (/\.(txt|md)$/i.test(file.name)) {
						const content = await file.text();
						if (!content.trim()) throw new Error("脚本文件没有正文。");
						next.push({ kind: "script", name: file.name, content });
					} else await addImage(file.name, file);
				}
			} else if (captureFrame) {
				const frame = await captureFrame();
				if (!/^data:image\/(png|jpeg);base64,/i.test(frame))
					throw new Error("未能获取可用的当前画面。");
				await addImage("当前画面.jpg", await (await fetch(frame)).blob());
			}
			if (alive.current) setFiles(next);
		} catch (e) {
			if (alive.current)
				setError(e instanceof Error ? e.message : "附件读取失败。");
		} finally {
			preparing.current = false;
			if (alive.current) setLoadingFiles(false);
		}
	}
	const hasImages = files.some((f) => f.kind === "image");
	const canSend =
		!busy &&
		!loadingFiles &&
		loaded &&
		(!!text.trim() || files.length > 0) &&
		(!hasImages || engine === "codex");
	async function send(selection?: {
		pending: PendingProjectChoice;
		projectId: string;
	}) {
		const latestReply = current?.messages.at(-1);
		const waiting = latestReply?.pendingProject;
		const ordinalReply = text
			.trim()
			.match(/^(?:选择|选)?第?\s*(\d+)\s*(?:个|项)?$/);
		const selected =
			ordinalReply && waiting?.candidates[Number(ordinalReply[1]) - 1];
		const choice =
			selection ??
			(selected && waiting && !files.length
				? { pending: waiting, projectId: selected.id }
				: undefined);
		if (
			choice &&
			(waiting?.source.messageId !== choice.pending.source.messageId ||
				!waiting?.candidates.some((item) => item.id === choice.projectId))
		)
			return;
		const attachments = choice ? [] : files;
		const images = attachments.flatMap((f) =>
			f.kind === "image" ? [{ name: f.name, dataUrl: f.dataUrl }] : [],
		);
		const scripts = attachments.flatMap((f) =>
			f.kind === "script"
				? ["【附带脚本原文 · " + f.name + "】\n" + f.content]
				: [],
		);
		const input = selection
			? "选择项目 " +
				selection.pending.candidates.find(
					(item) => item.id === selection.projectId,
				)?.name +
				"（" +
				selection.projectId +
				"）"
			: [text.trim(), ...scripts].filter(Boolean).join("\n\n") ||
				(images.length ? "请查看本轮附带的参考图。" : "");
		if (
			(selection ? busy || !loaded : !canSend) ||
			!input ||
			!current ||
			controller.current
		)
			return;
		const messageId = crypto.randomUUID();
		const sourceMessageId = choice?.pending.source.messageId ?? messageId;
		const chat = current,
			pendingId = crypto.randomUUID(),
			runner = new AbortController();
		const previous = chat.messages
			.filter((m) => m.state === "done")
			.map(({ role, text }) => ({ role, text }));
		controller.current = runner;
		setLive(pendingId);
		setError("");
		setReferences(false);
		let sent = false;
		try {
			await save(chat, (c) => ({
				...c,
				title: c.messages.length ? c.title : input.slice(0, 48),
				messages: [
					...c.messages,
					{
						id: messageId,
						role: "user",
						text: input,
						state: "done",
						...(images.length ? { images } : {}),
					},
					{
						id: pendingId,
						sourceMessageId,
						role: "assistant",
						text: "",
						state: "running",
					},
				],
			}));
			sent = true;
			if (!selection) {
				setFiles([]);
				setText("");
			}
			setPreference(pref + ":active", chat.id);
			runner.signal.throwIfAborted();
			const result = await onSend({
				message: input,
				turns: previous,
				signal: runner.signal,
				chatId: chat.id,
				messageId,
				choice,
				linkedTaskId: currentTaskId,
				images: images.map(({ dataUrl }) => ({ dataUrl })),
				pendingBrief: chat.messages.findLast(
					(m) => m.role === "assistant" && m.state === "done",
				)?.pendingBrief,
			});
			runner.signal.throwIfAborted();
			await save(chat, (c) => ({
				...c,
				messages: c.messages.map((m) =>
					m.id === pendingId ? { ...m, ...result, state: "done" } : m,
				),
			}));
		} catch (e) {
			const stopped = runner.signal.aborted;
			const detail = stopped
				? "已停止本次回复。"
				: e instanceof Error
					? e.message
					: "对话执行失败。";
			if (sent) {
				// Closing the editor can interrupt delivery after a durable write.
				// Keep that reply recoverable under its original user message.
				if (
					!alive.current &&
					(await loadProjectQueue(sourceMessageId).catch(() => undefined))
				)
					return;
				try {
					await save(chat, (c) => ({
						...c,
						messages: c.messages.map((m) =>
							m.id === pendingId
								? { ...m, text: detail, state: stopped ? "stopped" : "error" }
								: m,
						),
					}));
				} catch {
					if (alive.current)
						setError("对话结果未能保存，请检查浏览器可用空间。");
				}
			} else if (alive.current) setError(detail);
		} finally {
			if (controller.current === runner) {
				controller.current = null;
				if (alive.current) setLive("");
			}
		}
	}
	async function recover({
		chat,
		message,
	}: {
		chat: Chat;
		message: ChatMessage;
	}) {
		if (controller.current || busy || !message.sourceMessageId) return;
		const runner = new AbortController();
		controller.current = runner;
		setLive(message.id);
		setError("");
		try {
			const reply = await onResume({
				sourceId: message.sourceMessageId,
				chatId: chat.id,
				signal: runner.signal,
			});
			if (!reply) throw new Error("未找到本对话的任务记录。");
			await save(chat, (saved) => ({
				...saved,
				messages: saved.messages.map((item) =>
					item.id === message.id ? { ...item, ...reply, state: "done" } : item,
				),
			}));
		} catch (cause) {
			if (alive.current)
				setError(cause instanceof Error ? cause.message : "无法恢复项目任务。");
		} finally {
			controller.current = null;
			if (alive.current) setLive("");
		}
	}
	function stop() {
		controller.current?.abort();
		onStop();
	}
	return (
		<aside
			ref={sidebarRef}
			onFocusCapture={() => focusChat(true)}
			onBlurCapture={(e) => {
				if (!e.currentTarget.contains(e.relatedTarget as Node | null))
					focusChat(false);
			}}
			className="ad-conversation"
			data-collapsed={collapsed}
			aria-label="剪辑 Agent 对话"
		>
			{collapsed ? (
				<Button
					variant="ghost"
					size="icon"
					aria-label="展开 AI 对话"
					title="展开 AI 对话"
					onClick={() => fold(false)}
				>
					<PanelRightOpen />
				</Button>
			) : (
				<>
					<header className="ad-conversation-bar">
						<MessageSquare size={16} />
						<h2>AI 对话</h2>
						<Button
							variant="ghost"
							size="icon"
							aria-label="对话历史"
							title="对话历史"
							aria-expanded={historyOpen}
							onClick={() => {
								setHistoryOpen((v) => !v);
								setReferences(false);
							}}
						>
							<History />
						</Button>
						<Button
							variant="ghost"
							size="icon"
							aria-label="新建对话"
							title="新建对话"
							disabled={working || !loaded || loadingFiles}
							onClick={() => activate(emptyChat(projectId))}
						>
							<Plus />
						</Button>
						<Button
							variant="ghost"
							size="icon"
							aria-label="收起 AI 对话"
							title="收起 AI 对话"
							onClick={() => fold(true)}
						>
							<PanelRightClose />
						</Button>
					</header>
					<ResizablePanelGroup
						direction="vertical"
						autoSaveId="ad-chat-composer"
						className="min-h-0 flex-1"
					>
						<ResizablePanel
							id="messages"
							order={1}
							defaultSize={83}
							minSize={15}
							className="flex min-h-0 flex-col"
						>
							{historyOpen && (
								<section
									className="ad-conversation-menu"
									aria-label="项目对话历史"
								>
									{!chats.length && <p>该项目还没有已发送的对话。</p>}
									{chats.map((chat) => (
										<button
											key={chat.id}
											disabled={working || loadingFiles}
											onClick={() => activate(chat)}
											aria-current={chat.id === activeId ? "true" : undefined}
										>
											<MessageSquare size={14} />
											<span>{chat.title}</span>
											{chat.id === activeId && <Check size={13} />}
										</button>
									))}
								</section>
							)}
							<div
								ref={scroller}
								className="ad-conversation-feed"
								role="log"
								aria-label="对话消息"
							>
								{!current?.messages.length && (
									<p className="ad-chat-start">请开始对话</p>
								)}
								{current?.messages.map((m) => (
									<article
										className="ad-chat-message"
										data-role={m.role}
										key={m.id}
										data-state={m.state}
									>
										{m.role === "assistant" && (
											<small className="ad-chat-sender">
												<MessageSquare size={12} />
												剪辑 Agent
											</small>
										)}
										{m.state === "running" ? (
											<p className="ad-chat-run">
												{m.id === live ? (
													<>
														<LoaderCircle className="animate-spin" size={13} />
														{status || "正在处理…"}
													</>
												) : (
													"此轮尚未收到执行结果。"
												)}
											</p>
										) : (
											<p className="ad-chat-text">
												{m.state === "error" && <CircleAlert size={13} />}{" "}
												{m.text}
											</p>
										)}
										{m.sourceMessageId &&
											(m.state === "running" || m.state === "error") &&
											m.id !== live &&
											current && (
												<QueueRecovery
													sourceId={m.sourceMessageId}
													chatId={current.id}
													disabled={working}
													onRecover={() =>
														void recover({ chat: current, message: m })
													}
												/>
											)}
										{m.pendingProject &&
											m.id === current?.messages.at(-1)?.id &&
											m.pendingProject.candidates.map((project) => (
												<button
													type="button"
													key={project.id}
													className="ad-chat-card"
													disabled={working}
													onClick={() =>
														void send({
															pending: m.pendingProject!,
															projectId: project.id,
														})
													}
												>
													选择项目 {project.name}（{project.id}）
												</button>
											))}
										{m.images?.map((img, i) => (
											<figure key={i} className="ad-chat-picture">
												<img src={img.dataUrl} alt={img.name} />
												<figcaption>{img.name}</figcaption>
											</figure>
										))}
										{m.id === scriptMessage?.id && m.taskId && (
											<button
												className="ad-chat-card"
												onClick={() => onOpenTask(m.taskId)}
											>
												<FileText />
												<span>查看分镜脚本</span>
												<ChevronRight />
											</button>
										)}
										{m.clips?.map((clip, i) => (
											<button
												className="ad-chat-card"
												key={clip.url + i}
												onClick={() => setMedia(clip)}
											>
												<Film />
												<span>{clip.label}</span>
												<ChevronRight />
											</button>
										))}
									</article>
								))}
							</div>
							{media && (
								<section className="ad-chat-preview">
									<header>
										<span>{media.label}</span>
										<Button
											variant="ghost"
											size="icon"
											aria-label="关闭候选预览"
											onClick={() => setMedia(null)}
										>
											<X />
										</Button>
									</header>
									<video
										key={media.url}
										controls
										preload="metadata"
										src={media.url}
									/>
								</section>
							)}
							{error && (
								<p role="alert" className="ad-chat-error">
									{error}
								</p>
							)}
						</ResizablePanel>
						<ResizableHandle aria-label="调整消息输入区高度" />
						<ResizablePanel
							id="composer"
							order={2}
							defaultSize={17}
							minSize={minComposer}
							maxSize={70}
							className="flex min-h-0 flex-col !overflow-visible"
						>
							<form
								className="ad-chat-input"
								onSubmit={(e) => {
									e.preventDefault();
									void send();
								}}
							>
								{references && (
									<section
										className="ad-conversation-menu ad-chat-refs"
										aria-label="引用项目内容"
									>
										<input
											autoFocus
											value={search}
											onChange={(e) => setSearch(e.target.value)}
											aria-label="查找项目引用"
											placeholder="搜索原片、规格或标签"
										/>
										{currentTaskId && (
											<button
												type="button"
												onClick={() =>
													addReference("@当前分镜脚本「" + currentTaskId + "」")
												}
											>
												<FileText size={13} />
												当前分镜脚本
											</button>
										)}
										{refs.map(([label, ref]) => (
											<button
												key={ref}
												type="button"
												onClick={() => addReference(ref)}
											>
												<AtSign size={13} />
												<span>{label}</span>
											</button>
										))}
										{!refs.length && !currentTaskId && (
											<p>没有匹配的项目素材。</p>
										)}
									</section>
								)}
								<input
									ref={filePicker}
									type="file"
									hidden
									multiple
									accept="image/jpeg,image/png,.txt,.md"
									aria-label="选择参考图或脚本"
									onChange={(e) => {
										const picked = Array.from(e.currentTarget.files ?? []);
										e.currentTarget.value = "";
										if (picked.length) void attach(picked);
									}}
								/>
								{files.length > 0 && (
									<ul className="ad-chat-files">
										{files.map((f, i) => (
											<li key={i}>
												{f.kind === "image" ? (
													<img src={f.dataUrl} alt={f.name} />
												) : (
													<FileText size={15} />
												)}
												<span title={f.name}>{f.name}</span>
												<Button
													size="icon"
													variant="ghost"
													aria-label={"移除附件 " + f.name}
													disabled={loadingFiles || working}
													onClick={() =>
														setFiles((items) => items.filter((_, n) => n !== i))
													}
												>
													<X size={12} />
												</Button>
											</li>
										))}
									</ul>
								)}
								{hasImages && engine === "local" && (
									<button
										type="button"
										className="ad-chat-switch"
										onClick={() => onEngine("codex")}
									>
										切换到 Codex Agent 发送参考图
									</button>
								)}
								<textarea
									ref={textarea}
									rows={3}
									aria-label="给剪辑 Agent 发消息"
									disabled={!!live}
									placeholder="描述剪辑需求，或追问当前分镜…"
									value={text}
									onChange={(e) => setText(e.target.value)}
									onKeyDown={(e) => {
										if (
											e.key === "Enter" &&
											!e.shiftKey &&
											!e.nativeEvent.isComposing &&
											e.keyCode !== 229
										) {
											e.preventDefault();
											void send();
										}
									}}
								/>
								<div className="ad-chat-controls">
									<Button
										variant="ghost"
										size="icon"
										title="添加参考图或脚本"
										aria-label="添加参考图或脚本"
										disabled={working || loadingFiles}
										onClick={() => filePicker.current?.click()}
									>
										<Paperclip />
									</Button>
									{captureFrame && (
										<Button
											variant="ghost"
											size="icon"
											title="引用当前画面"
											aria-label="引用当前画面"
											disabled={working || loadingFiles}
											onClick={() => void attach()}
										>
											<Camera />
										</Button>
									)}
									<Button
										variant="ghost"
										size="icon"
										title="引用项目内容"
										aria-label="引用项目内容"
										aria-expanded={references}
										onClick={() => setReferences((v) => !v)}
									>
										<AtSign />
									</Button>
									<select
										aria-label="对话引擎"
										value={engine}
										disabled={working}
										onChange={(e) =>
											onEngine(e.target.value as ChatSidebarProps["engine"])
										}
									>
										<option value="codex">Codex 助手</option>
										<option value="local">本地规则</option>
									</select>
									{live ? (
										<Button
											size="icon"
											variant="secondary"
											title="停止回复"
											aria-label="停止回复"
											onClick={stop}
										>
											<Square size={12} />
										</Button>
									) : (
										<Button
											type="submit"
											size="icon"
											title="发送消息"
											aria-label="发送消息"
											disabled={!canSend}
										>
											<ArrowUp />
										</Button>
									)}
								</div>
							</form>
						</ResizablePanel>
					</ResizablePanelGroup>
				</>
			)}
		</aside>
	);
}
