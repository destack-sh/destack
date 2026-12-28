import type { ObjectServer } from "@destack/object";
import { LocaleTag } from "@destack/locale";
import type { UniverseOrigin } from "../address/address.ts";
import type { AccountMail } from "../authentication/mail.ts";
import { securityEvent } from "../object/security-event.ts";
import { user } from "../object/user.ts";

/** What security events are mailed with. */
export interface SecurityEventOptions {
    /** The universe, whose security page the emails link to. */
    readonly universe: UniverseOrigin;
    /** The emails of the account. */
    readonly mail: Pick<AccountMail, "security">;
}

/** Mail each security event to its person. */
export function securityEventServer(
    options: SecurityEventOptions,
): ObjectServer<typeof securityEvent> {
    return {
        controllers: [
            {
                name: "mail",
                reconcile: async ({ database, rows, mutate }) => {
                    for (const row of rows) {
                        // mail the event to a person with an address
                        const person = await database
                            .snapshot()
                            .read(user.table)
                            .findFirst({ where: { id: row.scope } });
                        if (typeof person?.email === "string") {
                            await options.mail.security({
                                id: row.id,
                                kind: row.kind,
                                title: row.title,
                                address: person.email,
                                locale: LocaleTag.parse(person.locale),
                                link: options.universe.page("security"),
                            });
                        }

                        // delete it once its email is sent
                        await mutate([securityEvent.call("delete", securityEvent.target(row))]);
                    }
                },
            },
        ],
    };
}
