import { principal } from "@destack/access";
import { ObjectPermalink } from "@destack/account/address";
import { MailCard, type MailBlock } from "@destack/email/letterhead";
import { argument, type Localization, plural, t } from "@destack/locale";
import type { Content } from "@destack/message/object";
import { type MethodCall, ObjectHeading } from "@destack/object";
import { type ObjectReference, Scope } from "@destack/sync";
import type { Recipient } from "../message/index.ts";
import { Banner } from "../notification/banner.ts";
import type { InboxGroup } from "../notification/inbox.ts";
import type { Notice } from "../object/notice.ts";
import { notification } from "../object/notification.ts";
import type { NotificationServer } from "./server.ts";

/** The emails of a person's notifications, in the language they read. */
export class NotificationMail {
    /** The call in the person's home. */
    readonly #call: MethodCall;
    /** Where the person receives emails, with what they link. */
    readonly #recipient: Recipient;
    /** The language of the emails. */
    readonly #locale: Localization;

    /** Write emails for a person. */
    private constructor(call: MethodCall, recipient: Recipient, locale: Localization) {
        this.#call = call;
        this.#recipient = recipient;
        this.#locale = locale;
    }

    /** Write emails for a person, with the texts of this package. */
    static async open(
        call: MethodCall,
        recipient: Recipient,
        server: NotificationServer,
    ): Promise<NotificationMail> {
        const packages = [import.meta.destack.package.id];
        const locale = await server.localization(call, packages, recipient);

        return new NotificationMail(call, recipient, locale);
    }

    /** Write the email of a banner: what happened, the object, the words and a button. */
    async write(banner: Banner, { change }: Pick<Notice, "change">): Promise<Content> {
        // say where it happened, outside the person's own home
        const { title: event, subtitle, body, object, notice } = banner;
        const space =
            notice.scope === banner.scope
                ? undefined
                : await ObjectHeading.findPrincipal(
                      this.#call,
                      principal.space.reference(Scope.universe.id, notice.scope),
                  );
        const happened =
            space === undefined
                ? event
                : this.#locale.render(t`${argument("event")} in ${argument("space")}`, {
                      event,
                      space,
                  });

        // review a request, open anything else, and quote what somebody wrote
        const isRequest = notification.is(object);
        const label = isRequest ? t.context("action")`Review` : t.context("action")`Open`;
        const words: readonly MailBlock[] =
            body === ""
                ? []
                : [{ kind: isRequest || change.text === "" ? "text" : "quote", text: body }];
        const card = new MailCard([
            { kind: "muted", text: happened },
            { kind: "title", text: subtitle ?? event },
            ...words,
            { kind: "button", title: this.#locale.render(label), url: this.#link(object) },
        ]);

        return this.#content(
            card,
            subtitle === undefined ? event : `${subtitle} · ${event}`,
            body === "" ? happened : body,
        );
    }

    /** Write the summary of groups, each linking its object, with a button to the inbox. */
    summarize(groups: readonly InboxGroup[], latest: ObjectReference): Content {
        // write an entry for the strongest notification of each group, with how many more it has
        const entries = groups.map(({ first, entries: { length } }) => {
            const { title, subtitle, object } = Banner.of(first.notification, first.notice);
            const text =
                length === 1
                    ? title
                    : this.#locale.render(t`${argument("event")} · ${argument("count")} more`, {
                          event: title,
                          count: length - 1,
                      });

            return {
                kind: "entry",
                title: subtitle ?? title,
                text,
                url: this.#link(object),
            } as const;
        });

        // title it by how many there are
        const count = groups.reduce((sum, { entries: { length } }) => sum + length, 0);
        const title = this.#locale.render(
            t`${plural(argument("count"), { one: "# notification", other: "# notifications" })}`,
            { count },
        );
        const card = new MailCard([
            { kind: "title", text: title },
            ...entries,
            {
                kind: "button",
                title: this.#locale.render(t.context("action")`Open inbox`),
                url: this.#link(latest),
            },
        ]);

        return this.#content(card, title, entries.map((each) => each.title).join(" · "));
    }

    /** Link an object at the universe. */
    #link(object: ObjectReference): URL {
        return new URL(ObjectPermalink.of(object), this.#recipient.links.origin);
    }

    /** Write a card as an email. */
    #content(card: MailCard, subject: string, preview: string): Content {
        return {
            channel: "email",
            ...card.write({ subject, preview, locale: this.#recipient.locale }),
        };
    }
}
