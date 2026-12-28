import type { MethodMessage, ObjectType } from "@destack/object";
import type { ActionChange } from "../page/action.ts";
import { ActionRegistryContext } from "../page/context.ts";
import { useContext } from "solid-js";
import type { ScopeOptions } from "./query.ts";

/** Tell the person of each change that fails, where the page shows it. */
export function useReport({
    refusals,
}: ScopeOptions): (change: ActionChange, answered: PromiseLike<unknown>) => void {
    const actions = useContext(ActionRegistryContext);

    return (change, answered) => {
        if (refusals !== "caller") {
            answered.then(undefined, (error: unknown) => actions.refuse(change, error));
        }
    };
}

/** Read a method's call on one object as the change it makes. */
export function changeOf(object: ObjectType, method: string): ActionChange {
    return {
        key: `call-${object.package.id}/${object.name}.${method}`,
        message: (which: MethodMessage) => object.message(method, which, object.amount(1)),
    };
}
