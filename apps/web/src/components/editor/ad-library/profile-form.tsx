import { useState } from "react";
import { openAiSettings } from "@/lib/ad-runtime/ai-settings-client";
import {
	modelChoices,
	textOnlyModels,
	type Profile,
	type ProfileProvider,
	type Command,
	type Run,
} from "./types";

export function ProfileForm({
	profile,
	command,
	run,
	busy,
	onSaved,
}: {
	profile: Profile;
	command: Command;
	run: Run;
	busy: boolean;
	onSaved: (p: Profile) => void;
}) {
	const [provider, setProvider] = useState<ProfileProvider>(profile.providerRef);
	const [model, setModel] = useState(profile.modelId);
	const [types, setTypes] = useState(profile.acceptedMediaTypes);
	const managed = profile.aiRevision !== undefined;
	const group =
		modelChoices.find((item) => item.providerRef === provider) ?? modelChoices[0];
	return (
		<form
			className="ad-detail"
			onSubmit={(e) => {
				e.preventDefault();
				run(async () => {
					onSaved(
						await command<Profile>("saveMediaProfile", {
							providerRef: provider,
							modelId: model,
							acceptedMediaTypes: types,
						}),
					);
				});
			}}
		>
			<fieldset disabled={busy}>
				{managed ? (
					<div className="ad-actions">
						<p>素材解析与选段 · {profile.providerRef === "deepseek" ? "DeepSeek" : "Codex"} · {profile.modelId}</p>
						<button type="button" className="ad-secondary" onClick={() => openAiSettings()}>打开 AI 服务设置</button>
					</div>
				) : <>
				<label>
					素材解析与选段模型
					<select
						value={provider + ":" + model}
						onChange={(e) => {
							const [nextProvider, nextModel] = e.currentTarget.value.split(":");
							const next = modelChoices.find(
								(item) => item.providerRef === nextProvider,
							);
							if (!next || !(next.models as readonly string[]).includes(nextModel))
								return;
							setProvider(next.providerRef);
							setModel(nextModel);
						}}
					>
						{modelChoices.map((item) => (
							<optgroup key={item.providerRef} label={item.label}>
								{item.models.map((m) => (
									<option key={m} value={item.providerRef + ":" + m}>
										{m}
									</option>
								))}
							</optgroup>
						))}
					</select>
				</label>
				<p>
					{group.hint}
					{provider === profile.providerRef && !profile.credentialAvailable
						? " 当前未检测到该服务的密钥。"
						: ""}
				</p>
				{textOnlyModels.has(model) ? (
					<p role="alert">
						该模型只读文字：可以选段，但解析素材画面会被拒绝，请另选能读画面的模型再解析。
					</p>
				) : null}
				</>}
				{managed && !profile.credentialAvailable && <p role="alert">请在 AI 服务设置中完成凭据配置。</p>}
				<div className="ad-actions">
					{["video", "image"].map((t) => (
						<label key={t}>
							<input
								type="checkbox"
								checked={types.includes(t)}
								onChange={(e) => {
									const checked = e.currentTarget.checked;
									setTypes((values) =>
										checked ? [...values, t] : values.filter((v) => v !== t),
									);
								}}
							/>
							{t === "video" ? "视频" : "图片"}
						</label>
					))}
				</div>
				<button className="ad-primary" disabled={!types.length}>
					保存解析设置
				</button>
				<p role="status">
					{profile.configured
						? "已保存 · " + profile.providerRef + " / " + profile.modelId
						: "尚未保存解析设置"}
				</p>
			</fieldset>
		</form>
	);
}
