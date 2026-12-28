import type { SignInCode } from "@destack/account/better-auth";
import type { MailTransport } from "@destack/email/transport";
import type { Environment } from "@destack/environment";
import { Catalog, Localization } from "@destack/locale";
import type { BuildReader } from "@destack/package/manifest";
import { Uuid } from "@destack/schema";
import type { EmailSender } from "@destack/ui/email";

/** The icon of Destack, a picture as mail programs show no SVG. */
const ICON = new URL("https://destack.sh/icon.png");

/** What a universe mails with. */
export interface UniverseMailOptions {
    /** The transport. */
    readonly transport: MailTransport;
    /** The universe's address, which its emails lead to. */
    readonly origin: string;
    /** Open the universe's own release, whose catalogs translate its emails. */
    readonly release: () => Promise<BuildReader>;
    /** The universe's environment. */
    readonly environment: Pick<Environment, "clock" | "random">;
}

/** The emails a universe sends as Destack. */
export class UniverseMail {
    /** What it mails with. */
    readonly #options: UniverseMailOptions;

    /** Mail with a transport. */
    constructor(options: UniverseMailOptions) {
        this.#options = options;
    }

    /** Mail a sign-in code. */
    async signIn({ address, locale, ...code }: SignInCode): Promise<void> {
        // read the texts of the person's language, whose dates no email of a code shows
        const { transport, origin, release, environment } = this.#options;
        const catalogs = await Catalog.read(await release());
        const localization = Localization.of(locale, catalogs, {
            timeZone: "UTC",
            bidiIsolation: "none",
        });

        // load the email at the first code, as most of a universe's requests mail none
        const [{ Email }, { SignInEmail }] = await Promise.all([
            import("@destack/ui/email"),
            import("./sign-in.tsx"),
        ]);

        // send the email under a fresh key
        const sender: EmailSender = { title: "Destack", icon: ICON, page: new URL(origin) };
        await transport.send({
            ...Email.render(() => SignInEmail(code), { sender, localization }),
            to: address,
            key: Uuid.v4(environment.random),
            date: environment.clock.now(),
        });
    }
}
