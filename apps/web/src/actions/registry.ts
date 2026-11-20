import type {
	TAction,
	TActionFunc,
	TActionWithArgs,
	TActionWithOptionalArgs,
	TActionArgsMap,
	TArgOfAction,
	TInvocationTrigger,
} from "./types";

const boundActions = new Map<TAction, Set<unknown>>();

// eslint-disable-next-line opencut/prefer-object-params -- action registries read best as (action, handler).
export function bindAction<A extends TAction>(
	action: A,
	handler: TActionFunc<A>,
) {
	const handlers = boundActions.get(action) ?? new Set<unknown>();
	handlers.add(handler);
	boundActions.set(action, handlers);
}

// eslint-disable-next-line opencut/prefer-object-params -- action registries read best as (action, handler).
export function unbindAction<A extends TAction>(
	action: A,
	handler: TActionFunc<A>,
) {
	const handlers = boundActions.get(action);
	handlers?.delete(handler);
	if (handlers?.size === 0) boundActions.delete(action);
}

type InvokeActionFunc = {
	(
		action: TActionWithOptionalArgs,
		args?: undefined,
		trigger?: TInvocationTrigger,
	): void;
	<A extends TActionWithArgs>(
		action: A,
		args: TActionArgsMap[A],
		trigger?: TInvocationTrigger,
	): void;
};

// eslint-disable-next-line opencut/prefer-object-params -- dispatchers conventionally separate action, payload, and trigger.
export const invokeAction: InvokeActionFunc = <A extends TAction>(
	action: A,
	args?: TArgOfAction<A>,
	trigger?: TInvocationTrigger,
) => {
	boundActions.get(action)?.forEach((handler) => {
		// bindAction preserves the action/argument relationship at registration.
		// eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- A heterogeneous registry erases the action key's generic parameter.
		const bound = handler as (arg: TArgOfAction<A> | undefined, trigger?: TInvocationTrigger) => void;
		bound(args, trigger);
	});
};
