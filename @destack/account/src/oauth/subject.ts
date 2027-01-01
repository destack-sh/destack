import { schema } from "@destack/schema";

/** The grant type of a token exchanged for another (RFC 8693 2.1). */
export const TOKEN_EXCHANGE = "urn:ietf:params:oauth:grant-type:token-exchange";

/** The type of a subject token that is an access token the token endpoint issued (RFC 8693 3). */
export const ACCESS_TOKEN_TYPE = "urn:ietf:params:oauth:token-type:access_token";

/** The type of a subject token that is a person's personal access token. */
export const PERSONAL_ACCESS_TOKEN_TYPE =
    "urn:destack:params:oauth:token-type:personal-access-token";

/** The kinds of token a person's client exchanges for a package's (RFC 8693 3). */
export const SubjectTokenType = schema.enum([ACCESS_TOKEN_TYPE, PERSONAL_ACCESS_TOKEN_TYPE]);

/** A kind of token a person's client exchanges. */
export type SubjectTokenType = schema.Infer<typeof SubjectTokenType>;

/** A token a client exchanges and its kind (RFC 8693 2.1: subject_token and subject_token_type). */
export interface SubjectToken {
    /** The token. */
    readonly token: string;
    /** Its kind. */
    readonly type: SubjectTokenType;
}
