import type { ObjectStoreDescription } from "@destack/object/client";
import { DescriptionContext } from "../page/context.ts";
import { type Accessor, useContext } from "solid-js";

/** Follow what the machine serves: every app's packages, builds and object types. */
export function useDescription(): Accessor<ObjectStoreDescription> {
    return useContext(DescriptionContext);
}
