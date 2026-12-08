export { Procedure, type ProcedureAccess, EDITION_HEADER, VERSION_HEADER } from "./procedure.ts";

/** Describe event streams. */
export { eventIterator } from "@orpc/contract";

export type {
    AnyContractRouter as ProcedureRouter,
    ContractRouterClient as ProcedureClient,
    Route,
} from "@orpc/contract";
export * from "./bookmark.ts";
