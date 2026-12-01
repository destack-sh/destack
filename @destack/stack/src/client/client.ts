import type { ObjectClient, ObjectsOf } from "@destack/object/client";
import type stackPackage from "../package.ts";

/** A client of the stack package. */
export type StackClient = ObjectClient<ObjectsOf<typeof stackPackage>>;
