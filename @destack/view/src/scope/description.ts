import type { ObjectStoreDescription } from "@destack/object/client";
import { useMount } from "../page/context.ts";
import { type Accessor, createMemo } from "../solid/reactive.ts";

/** Follow what the machine serves: every app's packages, builds and object types. */
export function useDescription(): Accessor<ObjectStoreDescription> {
    const mounted = useMount();

    return createMemo(async () => await mounted().describe());
}
