"use client";

import { useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogBody,
	DialogClose,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";

export function McpPairingButton({ connected, connecting, connectWithCode, disconnect }: {
	connected: boolean;
	connecting: boolean;
	connectWithCode: (code: string) => string | undefined;
	disconnect: () => void;
}) {
	const [open, setOpen] = useState(false);
	const [value, setValue] = useState("");
	const [error, setError] = useState<string>();
	const trigger = useRef<HTMLButtonElement>(null);
	const codeId = useId();
	const errorId = useId();
	const label = connected ? "断开 MCP 连接" : connecting ? "取消 MCP 连接" : "连接 MCP";

	function changeOpen(next: boolean) {
		if (!next) {
			setValue("");
			setError(undefined);
		}
		setOpen(next);
	}

	return (
		<Dialog open={open} onOpenChange={changeOpen}>
			<Button ref={trigger} variant={connected ? "secondary" : "ghost"} size="sm"
				title={label} aria-label={label} aria-haspopup={!connected && !connecting ? "dialog" : undefined}
				onClick={() => {
					if (connected || connecting) disconnect();
					else changeOpen(true);
				}}>
				MCP{connected ? " · 已连接" : connecting ? " · 连接中" : ""}
			</Button>
			<DialogContent onCloseAutoFocus={event => {
				event.preventDefault();
				trigger.current?.focus();
			}}>
				<form onSubmit={event => {
					event.preventDefault();
					const message = connectWithCode(value);
					if (message) setError(message);
					else changeOpen(false);
				}}>
					<DialogHeader>
						<DialogTitle>连接 OpenCut MCP</DialogTitle>
						<DialogDescription>
							请粘贴 Agent 调用 <code>connection_info</code> 得到的配对码。连接后，该 Agent 可以读取和操作此浏览器中的工程。
						</DialogDescription>
					</DialogHeader>
					<DialogBody className="gap-2">
						<label htmlFor={codeId} className="text-sm font-medium">配对码</label>
						<Input id={codeId} type="password" autoComplete="off" value={value}
							aria-invalid={Boolean(error)} aria-describedby={error ? errorId : undefined}
							onChange={event => {
								setValue(event.target.value);
								setError(undefined);
							}} />
						{error && <p id={errorId} role="alert" className="text-destructive text-sm">{error}</p>}
					</DialogBody>
					<DialogFooter>
						<DialogClose asChild><Button variant="outline">取消</Button></DialogClose>
						<Button type="submit" disabled={!value.trim()}>连接</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}
