"use client";

import { useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { Button } from "../ui/button";
import { HugeiconsIcon } from "@hugeicons/react";
import { ArrowLeft01Icon, ArrowRight01Icon } from "@hugeicons/core-free-icons";
import { useRouter } from "next/navigation";

const STORAGE_KEY = "mobile-acknowledged";

const subscribeOnMount = () => () => {};
const serverSnapshot = () => null;
const browserSnapshot = () =>
	window.innerWidth < 1024 && localStorage.getItem(STORAGE_KEY) !== "true";

interface MobileGateProps {
	children: React.ReactNode;
}

export function MobileGate({ children }: MobileGateProps) {
	const router = useRouter();
	const needsAcknowledgement = useSyncExternalStore(subscribeOnMount, browserSnapshot, serverSnapshot);
	const [accepted, setAccepted] = useState(false);
	const show = accepted ? false : needsAcknowledgement;

	if (show === null) return null;
	if (!show) return <>{children}</>;

	const handleContinue = () => {
		localStorage.setItem(STORAGE_KEY, "true");
		setAccepted(true);
	};

	const handleGoBack = () => {
		router.back();
	};

	return (
		<div className="bg-background relative flex h-screen w-screen flex-col overflow-hidden">
			<Button
				variant="text"
				className="absolute top-6 left-6 flex items-center gap-1 text-muted-foreground"
				onClick={handleGoBack}
			>
				<HugeiconsIcon icon={ArrowLeft01Icon} className="size-4" />
				<span className=" text-sm">返回</span>
			</Button>

			<div className="flex flex-1 flex-col justify-center gap-5 px-7">
				<div className="flex flex-col gap-3">
					<h1 className="text-foreground text-3xl font-bold tracking-tight">
						目前仅适配桌面端
					</h1>
					<p className="text-muted-foreground text-sm leading-relaxed">
						手机和 iPad 上的布局与功能可能异常，建议在电脑上打开。
					</p>
				</div>
				<div className="flex items-center gap-3">
					<Button onClick={handleContinue}>继续查看</Button>
					<Button variant="ghost" asChild>
						<Link href="/roadmap" className="flex items-center gap-1">
							开发路线图
							<HugeiconsIcon icon={ArrowRight01Icon} size={14} />
						</Link>
					</Button>
				</div>
			</div>
		</div>
	);
}
