"use client";

import { useState } from "react";
import type {
	ParamDefinition,
	NumberParamDefinition,
	ParamValue,
} from "@/params";
import {
	formatNumberForDisplay,
	getFractionDigitsForStep,
	snapToStep,
} from "@/utils/math";
import { SectionField } from "@/components/section";
import { NumberField } from "@/components/ui/number-field";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { ColorPicker } from "@/components/ui/color-picker";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { usePropertyDraft } from "../hooks/use-property-draft";
import { KeyframeToggle } from "./keyframe-toggle";
import { Textarea } from "@/components/ui/textarea";

const COMPACT_NUMBER_DISPLAY: Record<
	string,
	{ label?: string; unit: string; multiplier?: number; slider?: boolean }
> = {
	"transform.positionX": { label: "X", unit: "px" },
	"transform.positionY": { label: "Y", unit: "px" },
	"transform.scaleX": { label: "宽", unit: "%", multiplier: 100 },
	"transform.scaleY": { label: "高", unit: "%", multiplier: 100 },
	"transform.rotate": { label: "旋转", unit: "°" },
	volume: { unit: "dB" },
	opacity: { unit: "%", multiplier: 100, slider: true },
};

export function PropertyParamField({
	param,
	value,
	onPreview,
	onCommit,
	keyframe,
	layout,
}: {
	param: ParamDefinition;
	value: ParamValue;
	onPreview: (value: ParamValue) => void;
	onCommit: () => void;
	layout?: "inline" | "paired";
	keyframe?: {
		isActive: boolean;
		isDisabled: boolean;
		onToggle: () => void;
	};
}) {
	const keyframeToggle =
		keyframe && param.keyframable !== false ? (
			<KeyframeToggle
				isActive={keyframe.isActive}
				isDisabled={keyframe.isDisabled}
				title={`切换「${param.label}」关键帧`}
				onToggle={keyframe.onToggle}
			/>
		) : undefined;
	const input = (
		<ParamInput
			param={param}
			value={value}
			onPreview={onPreview}
			onCommit={onCommit}
			compact={layout !== undefined}
		/>
	);
	if (layout === "paired") {
		return (
			<div className="flex min-w-0 items-center gap-1.5">
				{input}
				{keyframeToggle}
			</div>
		);
	}

	return (
		<SectionField
			label={param.label}
			beforeLabel={keyframeToggle}
			layout={layout}
			className={
				layout === "inline" && param.key === "opacity"
					? "@max-[232px]:grid @max-[232px]:grid-cols-[minmax(0,1fr)_auto] @max-[232px]:gap-y-1 @max-[232px]:[&>label]:col-span-2"
					: undefined
			}
		>
			{input}
		</SectionField>
	);
}

function ParamInput({
	param,
	value,
	onPreview,
	onCommit,
	compact,
}: {
	param: ParamDefinition;
	value: ParamValue;
	onPreview: (value: ParamValue) => void;
	onCommit: () => void;
	compact: boolean;
}) {
	if (param.type === "number") {
		return (
			<NumberParamField
				param={param}
				compact={compact}
				value={typeof value === "number" ? value : Number(value)}
				onPreview={onPreview}
				onCommit={onCommit}
			/>
		);
	}

	if (param.type === "boolean") {
		return (
			<Switch
				aria-label={param.label}
				checked={Boolean(value)}
				onCheckedChange={(checked) => {
					onPreview(checked);
					onCommit();
				}}
			/>
		);
	}

	if (param.type === "select") {
		return (
			<Select
				value={String(value)}
				onValueChange={(selected) => {
					onPreview(selected);
					onCommit();
				}}
			>
				<SelectTrigger
					aria-label={param.label}
					className={
						compact ? "w-full min-w-0 max-w-36 rounded-sm text-xs" : "w-full"
					}
				>
					<SelectValue />
				</SelectTrigger>
				<SelectContent>
					{param.options.map((option) => (
						<SelectItem key={option.value} value={option.value}>
							{option.label}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
		);
	}

	if (param.type === "color") {
		return (
			<ColorPicker
				value={String(value).replace(/^#/, "").toUpperCase()}
				onChange={(color) => onPreview(`#${color}`)}
				onChangeEnd={(color) => {
					onPreview(`#${color}`);
					onCommit();
				}}
			/>
		);
	}

	if (param.type === "text") {
		return (
			<Textarea
				value={String(value)}
				onChange={(event) => onPreview(event.currentTarget.value)}
				onBlur={onCommit}
			/>
		);
	}

	if (param.type === "font") {
		return (
			<input
				className="border-input bg-accent h-9 w-full rounded-md border px-3 text-sm outline-none"
				value={String(value)}
				onChange={(event) => onPreview(event.currentTarget.value)}
				onBlur={onCommit}
			/>
		);
	}

	return null;
}

function NumberParamField({
	param,
	value,
	onPreview,
	onCommit,
	compact,
}: {
	param: NumberParamDefinition;
	value: number;
	onPreview: (value: number) => void;
	onCommit: () => void;
	compact: boolean;
}) {
	const display = compact ? COMPACT_NUMBER_DISPLAY[param.key] : undefined;
	const unitMultiplier = display?.multiplier ?? 1;
	const min = param.min * unitMultiplier;
	const max = param.max === undefined ? undefined : param.max * unitMultiplier;
	const step = param.step * unitMultiplier;
	const displayMultiplier = (param.displayMultiplier ?? 1) * unitMultiplier;
	const committedDisplayValue = value * displayMultiplier;
	const [sliderValue, setSliderValue] = useState<number | null>(null);
	const displayValue = sliderValue ?? committedDisplayValue;
	const clampDisplayValue = (nextDisplayValue: number) =>
		Math.max(
			min,
			max !== undefined ? Math.min(max, nextDisplayValue) : nextDisplayValue,
		);

	const previewFromDisplay = (displayVal: number) => {
		const clamped = clampDisplayValue(snapToStep({ value: displayVal, step }));
		onPreview(clamped / displayMultiplier);
	};

	const maxFractionDigits = getFractionDigitsForStep({ step });

	const draft = usePropertyDraft({
		displayValue: formatNumberForDisplay({
			value: displayValue,
			maxFractionDigits,
		}),
		parse: (input) => {
			const parsed = parseFloat(input);
			if (Number.isNaN(parsed)) return null;
			return clampDisplayValue(snapToStep({ value: parsed, step }));
		},
		onPreview: previewFromDisplay,
		onCommit,
	});

	const handleReset = () => {
		onPreview(param.default);
		onCommit();
	};

	const finishSliderChange = () => {
		// Radix calls onValueCommit before onValueChange for keyboard input.
		queueMicrotask(() => {
			onCommit();
			setSliderValue(null);
		});
	};

	return (
		<>
			{display?.slider && (
				<Slider
					thumbLabel={param.label}
					value={[displayValue]}
					min={min}
					max={max}
					step={step}
					className="h-7 min-w-0 flex-1"
					onValueChange={([next]) => {
						setSliderValue(next);
						previewFromDisplay(next);
					}}
					onValueCommit={finishSliderChange}
					onPointerUp={() => {
						if (sliderValue === committedDisplayValue) finishSliderChange();
					}}
					onPointerCancel={finishSliderChange}
				/>
			)}
			<NumberField
				aria-label={param.label}
				title={param.label}
				compact={compact}
				className={
					display?.slider
						? "w-16 shrink-0"
						: param.key === "volume" && compact
							? "max-w-36"
							: undefined
				}
				icon={display?.label ?? param.shortLabel}
				suffix={display?.unit}
				value={draft.displayValue}
				dragSensitivity="slow"
				isDefault={value === param.default}
				onFocus={draft.onFocus}
				onChange={draft.onChange}
				onBlur={draft.onBlur}
				onScrub={previewFromDisplay}
				onScrubEnd={onCommit}
				onReset={handleReset}
			/>
		</>
	);
}
