import type { IconSprite } from "@destack/icon/sprite";
import { createContext } from "solid-js";

/** The page's icons: their library and the symbols its document holds. */
export const IconSpriteContext = createContext<IconSprite>();
