import type { Search } from "@destack/db";
import { type Accessor, createContext } from "@destack/view";

/** The search around, null outside one. */
export const SearchContext = createContext<Accessor<Search> | null>(null);
