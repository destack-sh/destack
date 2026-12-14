import type { ObjectStoreDescription } from "@destack/object/client";
import { useMount } from "../page/context.ts";
import { type Accessor, createMemo } from "solid-js";

/** Follow what the machine serves: every app's packages, builds and object types. */
export function useObjectStoreDescription(): Accessor<ObjectStoreDescription> {
    // describe the machine on the first read
    const mount = useMount();

    return createMemo(async () => await mount().describe(), { lazy: true });
}
