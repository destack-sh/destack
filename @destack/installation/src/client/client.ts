import type { ObjectClient, ObjectsOf } from "@destack/object/client";
import type installationPackage from "../package.ts";

/** A client of the stack package. */
export type StackClient = ObjectClient<ObjectsOf<typeof installationPackage>>;
