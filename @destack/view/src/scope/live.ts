import { createContext } from "../solid/context.ts";

/** Whether the queries below follow each change, or end once they are complete as in a preview. */
export const LiveContext = createContext<boolean>(true);
