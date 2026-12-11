import { createContext, useContext } from "solid-js";
import { type Localization, SOURCE_LOCALIZATION } from "@destack/locale";

/** The person's localization, which a mounted view or a website provides. */
export const LocaleContext = createContext<Localization>(SOURCE_LOCALIZATION);

/** Read the person's localization to render messages and format values in. */
export function useLocale(): Localization {
    return useContext(LocaleContext);
}
