import type { LocaleTag } from "@destack/locale";
import type { SecurityEvent } from "../object/security-event.ts";

/** Who an email of the account goes to. */
interface Recipient {
    /** The email address of the person. */
    readonly address: string;
    /** The language the person reads. */
    readonly locale: LocaleTag;
}

/** A code that signs a person in. */
export interface SignInCode extends Recipient {
    /** The code. */
    readonly code: string;
    /** The page that enters the code. */
    readonly link: URL;
}

/** An email about a change to how a person signs in. */
export interface SecurityNotice extends Recipient, Pick<SecurityEvent, "id" | "kind" | "title"> {
    /** The page of the person's security. */
    readonly link: URL;
}

/** The emails of the account, which the universe sends. */
export interface AccountMail {
    /** Mail a code that signs a person in. */
    readonly signIn: (code: SignInCode) => Promise<void>;
    /** Mail a person about a change to how they sign in, once per event. */
    readonly security: (notice: SecurityNotice) => Promise<void>;
}
