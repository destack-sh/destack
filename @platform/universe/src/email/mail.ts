import type { AccountMail, SecurityNotice, SignInCode } from "@destack/account/authentication";
import { Letterhead } from "@destack/email/letterhead";
import type { MailTransport } from "@destack/email/transport";
import type { Environment } from "@destack/environment";
import { CatalogSource, Localization } from "@destack/locale";
import { Uuid } from "@destack/schema";
import type { JSX } from "@destack/view/solid";
import de from "../../locale/de.json" with { type: "json" };
import es from "../../locale/es.json" with { type: "json" };
import fr from "../../locale/fr.json" with { type: "json" };
import it from "../../locale/it.json" with { type: "json" };
import nl from "../../locale/nl.json" with { type: "json" };
import pt from "../../locale/pt.json" with { type: "json" };

/** The icon of Destack, a picture as mail programs show no SVG. */
const ICON = new URL("https://destack.sh/icon.png");

/** The translations of the emails. */
const CATALOGS = [de, es, fr, it, nl, pt];

/** What the universe mails with. */
export interface UniverseMailOptions {
    /** The transport. */
    readonly transport: MailTransport;
    /** The universe's address, which its emails lead to. */
    readonly origin: string;
    /** The universe's environment. */
    readonly environment: Pick<Environment, "clock" | "random">;
}

/** The components of the emails, which compile as they load. */
type EmailComponents = Pick<typeof import("@destack/ui/email"), "Email"> &
    Pick<typeof import("./sign-in.tsx"), "SignInEmail"> &
    Pick<typeof import("./security.tsx"), "SecurityEmail">;

/** The emails the universe sends as Destack. */
export class UniverseMail implements AccountMail {
    /** What it mails with. */
    readonly #options: UniverseMailOptions;
    /** The components of the emails. */
    readonly #components: EmailComponents;

    /** Mail with a transport and the components of the emails. */
    private constructor(options: UniverseMailOptions, components: EmailComponents) {
        this.#options = options;
        this.#components = components;
    }

    /** Load the components of the emails, so the first code waits for no compiler. */
    static async open(options: UniverseMailOptions): Promise<UniverseMail> {
        const [{ Email }, { SignInEmail }, { SecurityEmail }] = await Promise.all([
            import("@destack/ui/email"),
            import("./sign-in.tsx"),
            import("./security.tsx"),
        ]);

        return new UniverseMail(options, { Email, SignInEmail, SecurityEmail });
    }

    /** Mail a sign-in code. */
    async signIn({ address, locale, ...code }: SignInCode): Promise<void> {
        const { SignInEmail } = this.#components;
        const key = Uuid.v4(this.#options.environment.random);
        await this.#send(() => SignInEmail(code), { address, locale }, key);
    }

    /** Mail a person about a change to how they sign in, once per event. */
    async security({ address, locale, id, ...event }: SecurityNotice): Promise<void> {
        const { SecurityEmail } = this.#components;
        await this.#send(() => SecurityEmail(event), { address, locale }, id);
    }

    /** Send an email in the language of its person. */
    async #send(
        email: () => JSX.Element,
        { address, locale }: Pick<SignInCode, "address" | "locale">,
        key: string,
    ): Promise<void> {
        // write in the person's language, in any time zone as the emails show no date
        const { transport, origin, environment } = this.#options;
        const catalogs = CATALOGS.map((source) =>
            CatalogSource.compile(CatalogSource.parse(source)),
        );
        const localization = Localization.of(locale, catalogs, {
            timeZone: "UTC",
            bidiIsolation: "none",
        });

        // send it under its key
        const { Email } = this.#components;
        const letterhead = new Letterhead({
            title: "Destack",
            icon: ICON,
            footer: { kind: "page", url: new URL(origin) },
        });
        await transport.send({
            ...letterhead.wrap(Email.write(email, localization)),
            to: address,
            key,
            date: environment.clock.now(),
        });
    }
}
