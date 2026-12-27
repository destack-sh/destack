import type { Environment } from "@destack/environment";
import type { SelectRecord } from "@destack/db";
import { Digest, type DigestCrypto } from "@destack/schema";
import { AccessError } from "../error/index.ts";
import type { accessRelationship } from "./table.ts";

/** The form of a link secret: 32 bytes as lowercase hexadecimal. */
const SECRET = /^[0-9a-f]{64}$/u;

/** A share link by its digest, with the secret where a relationship stores it. */
export interface LinkDigest {
    /** The digest a request's secret must match. */
    readonly digest: Digest;
    /** The secret, absent for a relationship under another one's link. */
    readonly secret?: string;
}

/** An unguessable secret that allows its holder through a relationship, stored as a digest. */
export class LinkSecret {
    /** The secret a request presents. */
    readonly secret: string;
    /** The digest relationships store. */
    readonly digest: Digest;

    /** Pair a secret with its digest. */
    constructor(secret: string, digest: Digest) {
        this.secret = secret;
        this.digest = digest;
    }

    /** Read a relationship row's link, if it has one. */
    static from(
        row: Pick<SelectRecord<typeof accessRelationship>, "linkSecret" | "linkDigest">,
    ): LinkSecret | undefined {
        return row.linkSecret === null || row.linkDigest === null
            ? undefined
            : new LinkSecret(row.linkSecret, Digest.parse(row.linkDigest));
    }

    /** Create a new secret with its digest. */
    static async create(environment: Pick<Environment, "crypto" | "random">): Promise<LinkSecret> {
        const secret = environment.random.bytes(32).toHex();

        return new LinkSecret(secret, await LinkSecret.digest(secret, environment.crypto));
    }

    /** Hash a presented secret into the digest requests send and refuse unknown secrets. */
    static async digest(secret: string, crypto: DigestCrypto): Promise<Digest> {
        // reject secrets access never created
        if (!SECRET.test(secret)) {
            throw AccessError.of("LINK_SECRET_DENIED", "link secret is forbidden: does not match");
        }

        // hash the secret
        return Digest.of(secret, crypto);
    }
}
