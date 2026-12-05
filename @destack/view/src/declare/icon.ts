import { IconLibrary } from "@destack/icon";
import { createContext } from "solid-js";

/** The icons the packages of the page declare, none outside a page. */
export const IconLibraryContext = createContext(new IconLibrary([]));
