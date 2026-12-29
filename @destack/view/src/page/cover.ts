import type { ObjectReference } from "@destack/sync";
import { createContext } from "../solid/context.ts";

/** The object whose stored cover the content is captured for, null outside a capture. */
export const CoverCaptureContext = createContext<ObjectReference | null>(null);
