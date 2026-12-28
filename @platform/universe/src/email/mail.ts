import type { SignInCode } from "@destack/account/better-auth";
import { Letterhead } from "@destack/email/letterhead";
import type { MailTransport } from "@destack/email/transport";
import type { Environment } from "@destack/environment";
import { CatalogSource, Localization } from "@destack/locale";
import { Uuid } from "@destack/schema";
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
    Pick<typeof import("./sign-in.tsx"), "SignInEmail">;

/** The emails the universe sends as Destack. */
export class UniverseMail {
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
        const [{ Email }, { SignInEmail }] = await Promise.all([
            import("@destack/ui/email"),
            import("./sign-in.tsx"),
        ]);

        return new UniverseMail(options, { Email, SignInEmail });
    }

    /** Mail a sign-in code. */
    async signIn({ address, locale, ...code }: SignInCode): Promise<void> {
        // write in the person's language, in any time zone as the email shows no date
        const { transport, origin, environment } = this.#options;
        const catalogs = CATALOGS.map((source) =>
            CatalogSource.compile(CatalogSource.parse(source)),
        );
        const localization = Localization.of(locale, catalogs, {
            timeZone: "UTC",
            bidiIsolation: "none",
        });

        // send the email under a fresh key
        const { Email, SignInEmail } = this.#components;
        const letterhead = new Letterhead({
            title: "Destack",
            icon: ICON,
            footer: { kind: "page", url: new URL(origin) },
        });
        await transport.send({
            ...letterhead.wrap(Email.write(() => SignInEmail(code), localization)),
            to: address,
            key: Uuid.v4(environment.random),
            date: environment.clock.now(),
        });
    }
}
