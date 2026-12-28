import type { Environment } from "@destack/environment";
import {
    generateAuthenticationOptions,
    generateRegistrationOptions,
    type PublicKeyCredentialCreationOptionsJSON,
    type PublicKeyCredentialRequestOptionsJSON,
    verifyAuthenticationResponse,
    verifyRegistrationResponse,
} from "@simplewebauthn/server";
import type { UniverseOrigin } from "../address/address.ts";
import { AccountError } from "../error/error.ts";
import { type Factor, type PasskeyCredential, PasskeyTransport } from "../object/factor.ts";
import type { PasskeyAssertion, PasskeyRegistration } from "./request.ts";

/** The name devices list a passkey under. */
const RELYING_PARTY = "Destack";

/** The random bytes of a challenge, twice the 16 WebAuthn 13.4.3 asks for at least. */
const CHALLENGE_BYTES = 32;

/** A passkey, by what a browser recognizes it with. */
type Passkey = Pick<Factor, "credentialId" | "credential">;

/** The universe as passkeys know it: the relying party they belong to (WebAuthn 4). */
export class RelyingParty {
    /** The host name passkeys belong to. */
    readonly id: string;
    /** The origin a passkey answers on. */
    readonly origin: string;
    /** The randomness of challenges. */
    readonly #random: Environment["random"];

    /** Describe a universe as passkeys know it. */
    constructor(universe: UniverseOrigin, random: Environment["random"]) {
        this.id = new URL(universe.issuer).hostname;
        this.origin = universe.origin;
        this.#random = random;
    }

    /** Ask a person's device for a new passkey it does not know yet. */
    creation(
        person: { readonly id: string; readonly email: string; readonly name: string },
        passkeys: readonly Passkey[],
    ): Promise<PublicKeyCredentialCreationOptionsJSON> {
        return generateRegistrationOptions({
            rpName: RELYING_PARTY,
            rpID: this.id,
            userID: new TextEncoder().encode(person.id),
            userName: person.email,
            userDisplayName: person.name,
            challenge: this.#random.bytes(CHALLENGE_BYTES),
            attestationType: "none",
            excludeCredentials: descriptors(passkeys),
            authenticatorSelection: { residentKey: "required", userVerification: "required" },
        });
    }

    /** Ask for an answer by a passkey: one of a person's, or any for a signed-out browser. */
    request(passkeys: readonly Passkey[]): Promise<PublicKeyCredentialRequestOptionsJSON> {
        return generateAuthenticationOptions({
            rpID: this.id,
            challenge: this.#random.bytes(CHALLENGE_BYTES),
            allowCredentials: descriptors(passkeys),
            userVerification: "required",
        });
    }

    /** Accept a new passkey for a challenge, answering its credential. */
    async register(
        registration: PasskeyRegistration,
        challenge: string,
    ): Promise<{ readonly credentialId: string; readonly credential: PasskeyCredential }> {
        // verify the device's answer
        const transports = (registration.response.transports ?? []).flatMap((transport) => {
            const known = PasskeyTransport.safeParse(transport);

            return known.success ? [known.data] : [];
        });
        const verified = await verifyRegistrationResponse({
            response: { ...registration, response: { ...registration.response, transports } },
            expectedChallenge: challenge,
            expectedOrigin: this.origin,
            expectedRPID: this.id,
            requireUserVerification: true,
        }).catch(refuse);
        if (!verified.verified) {
            throw refusal();
        }

        // return its public key and counter
        const { credential } = verified.registrationInfo;

        return {
            credentialId: credential.id,
            credential: {
                kind: "passkey",
                publicKey: credential.publicKey.toBase64({ alphabet: "base64url" }),
                counter: credential.counter,
                transports,
            },
        };
    }

    /** Accept an answer by a passkey for a challenge, answering the credential with its counter. */
    async authenticate(
        assertion: PasskeyAssertion,
        credential: PasskeyCredential,
        challenge: string,
    ): Promise<PasskeyCredential> {
        // verify the signature, the origin, the relying party and the counter
        const verified = await verifyAuthenticationResponse({
            response: assertion,
            expectedChallenge: challenge,
            expectedOrigin: this.origin,
            expectedRPID: this.id,
            credential: {
                id: assertion.id,
                publicKey: Uint8Array.fromBase64(credential.publicKey, { alphabet: "base64url" }),
                counter: credential.counter,
            },
            requireUserVerification: true,
        }).catch(refuse);
        if (!verified.verified) {
            throw refusal();
        }

        return { ...credential, counter: verified.authenticationInfo.newCounter };
    }
}

/** Describe passkeys as a browser recognizes them. */
function descriptors(passkeys: readonly Passkey[]) {
    return passkeys.flatMap(({ credentialId, credential }) =>
        credentialId !== null && credential.kind === "passkey"
            ? [{ id: credentialId, transports: [...credential.transports] }]
            : [],
    );
}

/** Refuse an answer the library does not accept, with its reason as the cause. */
function refuse(cause: unknown): never {
    throw refusal(cause);
}

/** Describe the refusal of a passkey's answer. */
export function refusal(cause?: unknown): Error {
    return AccountError.of(
        "PASSKEY_UNAUTHENTICATED",
        "authentication required: the passkey's answer is wrong",
        cause === undefined ? {} : { cause },
    );
}
