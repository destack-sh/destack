import { type Accessor, createContext, useContext } from "solid-js";
import { type Localization, SOURCE_LOCALIZATION } from "@destack/locale";

/** The person's current localization, which a mounted view or a website provides. */
export const LocaleContext = createContext<Accessor<Localization>>(() => SOURCE_LOCALIZATION);

/** Read the person's current localization to render messages and format values in. */
export function useLocale(): Accessor<Localization> {
    return useContext(LocaleContext);
}
