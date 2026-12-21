import { EVERY_SCOPE } from "@destack/object";
import { type Accessor, createContext, useContext } from "solid-js";
import { type LocaleTag, type Localization, SOURCE_LOCALIZATION } from "@destack/locale";
import { user } from "@destack/account/object";
import { type ObjectReplica, Subscription } from "@destack/object/client";
import { type Identifier, present, type TimeZone } from "@destack/schema";

/** The person's current localization, which a mounted view or a website provides. */
export const LocaleContext = createContext<Accessor<Localization>>(() => SOURCE_LOCALIZATION);

/** A person's language and time zone, as their profile stores them. */
export interface Language {
    /** The language and region the person reads. */
    readonly locale: LocaleTag;
    /** The time zone the person reads times in. */
    readonly timeZone: TimeZone;
}

/** The verbs of a person's language. */
export const Language = {
    /** Follow a person's language in their own scope, yielding each change. */
    async *follow(
        replica: ObjectReplica,
        person: Identifier<"user">,
        from: Language,
        signal: AbortSignal,
    ): AsyncGenerator<Language, void> {
        // follow the person's profile
        const profile = replica
            .$collection(user)
            .findFirst({ scope: EVERY_SCOPE, where: { id: person } })
            .subscribe();

        // yield its language and time zone on each complete change
        let last = from;
        try {
            for await (const { value: row, isComplete } of Subscription.watch(profile, signal)) {
                // wait for the profile until the replica has the query
                if (!isComplete) {
                    continue;
                }

                // yield a changed language or time zone
                const { locale, timeZone } = present(row, "the person's profile");
                if (locale !== last.locale || timeZone !== last.timeZone) {
                    last = { locale, timeZone };
                    yield last;
                }
            }
        } catch (error) {
            // leave a stopped follow
            if (!signal.aborted) {
                throw error;
            }
        } finally {
            await profile.close();
        }
    },
};

/** Read the person's current localization to render messages and format values in. */
export function useLocale(): Accessor<Localization> {
    return useContext(LocaleContext);
}
