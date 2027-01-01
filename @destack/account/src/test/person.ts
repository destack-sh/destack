import type { Environment } from "@destack/environment";
import type { Simulation } from "@destack/environment/simulation";
import { principal } from "@destack/access";
import { TokenCache } from "@destack/access/token";
import { Jwt, KeyPair, Proof } from "@destack/identity";
import { type Fetch, PackageMount, type Package } from "@destack/object";
import type { PackageId } from "@destack/package";
import {
    type ObjectClient,
    type ObjectsOf,
    type ClientOptions,
    ObjectCollection,
} from "@destack/object/client";
import { Identifier, present, schema, type UuidEnvironment } from "@destack/schema";
import { Scope, type Subject } from "@destack/sync";
import {
    bearer,
    type Credential,
    type Issuer,
    type SessionConsent,
    type TokenBinding,
    TokenSet,
} from "../client/index.ts";
import { account, Account, client, Region } from "../object/index.ts";
import type { PushSubscription, RegionCode } from "../object/index.ts";
import type { LocalTransport } from "@destack/email/local";
import { ACCESS_TOKEN_TYPE, type SubjectToken } from "../oauth/subject.ts";
import accountPackage from "../package.ts";
import { requestCode } from "./code.ts";

/** The milliseconds of a second, the unit of a JWT's times (RFC 7519 2). */
const SECOND_MILLISECONDS = 1000;

/** The consent of a person who approves every grant asked of them. */
export const APPROVING: SessionConsent = { decide: async () => "approve" };

/** A token exchanged for a package (RFC 8693), and when it expires. */
interface TestToken {
    /** The access token. */
    readonly accessToken: string;
    /** When it expires, in UTC epoch milliseconds. */
    readonly expiresAt: number;
}

/** Where people sign in as native clients do: the issuer, its mail and the region. */
export interface TestSignIn {
    /** The issuer people sign up and in with. */
    readonly issuer: Issuer;
    /** The mail the issuer's codes arrive in. */
    readonly mail: LocalTransport;
    /** The origin the packages answer at. */
    readonly origin: string;
    /** Send a request to the packages, as a native client's network does. */
    readonly fetch: (request: Request) => Promise<Response>;
    /** The world the person's calls run in, whose clock tokens expire by. */
    readonly environment: Environment;
    /** The simulation, which moves its time while a sign-in waits for a code. */
    readonly simulation: Pick<Simulation, "sleep">;
    /** The region new people sign up in. */
    readonly regionId: RegionCode;
}

/** A person's sign-in on a client, as a template stores it to restore the person. */
export const PersonSignIn = schema.object({
    /** The person's user. */
    id: schema.identifier("user"),
    /** The email the person signs in with. */
    email: schema.string(),
    /** The handle of the person's personal account. */
    handle: schema.string(),
    /** The client the person signed in on. */
    clientId: schema.identifier("client"),
    /** The tokens the client holds. */
    tokens: schema.object({
        /** The access token for the account package. */
        accessToken: schema.string(),
        /** When the access token expires, in UTC epoch milliseconds. */
        expiresAt: schema.number(),
        /** The refresh token, null for a client that asked none. */
        refreshToken: schema.string().nullable(),
    }),
});
/** A person's sign-in on a client, as a template stores it to restore the person. */
export type PersonSignIn = schema.Infer<typeof PersonSignIn>;

/** A person signed in on a client of their own, calling packages with a token for each. */
export class TestPerson implements Credential {
    /** The person's user. */
    readonly id: Identifier<"user">;
    /** The person as a principal. */
    readonly subject: Subject;
    /** The email the person signs in with. */
    readonly email: string;
    /** The person's personal account. */
    readonly account: Identifier<"account">;
    /** The person's home space. */
    readonly home: Identifier<"space">;
    /** The handle of the person's personal account. */
    readonly handle: string;
    /** The client the person signed in on. */
    readonly clientId: Identifier<"client">;
    /** The tokens of the person's client, refreshed once the access token expires. */
    #client: Promise<TokenSet>;
    /** Where the person signed in. */
    readonly #signIn: TestSignIn;
    /** The tokens exchanged for packages, by package and binding, reused as clients reuse them. */
    readonly #tokens = new TokenCache();

    /** Describe a signed-in person. */
    constructor(signIn: TestSignIn, person: PersonSignIn) {
        // store where the person signed in, their identities and their token
        this.#signIn = signIn;
        this.id = person.id;
        this.subject = principal.user.reference(Scope.universe.id, person.id);
        this.email = person.email;
        this.account = Account.personal(person.id);
        this.home = Account.home(this.account);
        this.handle = person.handle;
        this.clientId = person.clientId;
        this.#client = Promise.resolve(person.tokens);
    }

    /** Sign the person in on a new browser, and subscribe the browser to pushes. */
    async subscribe(push: PushSubscription): Promise<Identifier<"client">> {
        // register the browser with its key
        const { environment } = this.#signIn;
        const accounts = this.client(accountPackage);
        const scope = this.id;
        const { id } = await accounts.client.create({ scope, name: "Firefox", kind: "browser" });
        const { pair } = await KeyPair.generate(environment.crypto);
        const prove = () =>
            Proof.sign(pair.privateKey, pair.publicKey, id, environment.clock.now(), environment);
        const parent = { ...client.typeReference, id };
        await accounts.key.create({
            scope,
            parent,
            publicKey: pair.publicKey,
            proof: await prove(),
        });

        // link a new session to the browser, and end the client the session started on
        const signedIn = await TestPerson.signIn(this.#signIn, this.email);
        await signedIn.client(accountPackage).client.link({ scope, id, proof: await prove() });
        await accounts.client.revoke({ scope, id: signedIn.clientId });
        await accounts.client.subscribe({ scope, id, push });

        return id;
    }

    /** Sign a person up or in with a mailed code, as a native client does, on a new client. */
    static async signIn(signIn: TestSignIn, email: string): Promise<TestPerson> {
        // mail the code and read it from the test mail
        await requestCode(() => signIn.issuer.sendCode(email), signIn.simulation);
        const codes = (await signIn.mail.codes()).filter((mailed) => mailed.email === email);
        const code = present(codes.at(-1), `a code mailed to ${email}`).otp;

        // redeem it on a new client, signing a new person up in the region
        const clientId = Identifier.create("client", signIn.environment);
        const { tokens, userId } = await signIn.issuer.redeemCode(clientId, email, code, {
            name: email,
            handle: freshHandle(signIn.environment),
            regionId: signIn.regionId,
            timeZone: "UTC",
            locale: "en",
        });

        // read the handle of the person's account, a new one's or an existing one's
        const personal = await signIn.issuer
            .accounts(tokens.accessToken)
            .account.get(account.reference(userId, Account.personal(userId)));

        return new TestPerson(signIn, {
            id: userId,
            email,
            handle: personal.handle,
            clientId,
            tokens,
        });
    }

    /** Reach a package as the person, through its typed client, bound to a space when given. */
    client<Handle extends Package>(
        handle: Handle,
        bound: TokenBinding = {},
    ): ObjectClient<ObjectsOf<Handle>> {
        return ObjectCollection.http(
            handle,
            this.endpoint(handle, bound),
            this.#signIn.environment,
        );
    }

    /** Address a package as the person, with a token for it exchanged again once it expires. */
    endpoint(handle: Package, bound: TokenBinding = {}): ClientOptions {
        return {
            url: PackageMount.url(this.#signIn.origin, handle.id),
            fetch: this.fetch(handle.id, bound),
        };
    }

    /** Add the person's token for a package to a request, bound as asked. */
    async authorize(
        request: Request,
        audience: PackageId,
        binding: TokenBinding,
    ): Promise<Request> {
        const { accessToken } = await this.exchange(audience, binding);

        return bearer(request, accessToken);
    }

    /** Create a fetch calling a package as the person, under a binding. */
    fetch(audience: PackageId, bound: TokenBinding = {}): Fetch {
        return async (request) => {
            return this.#signIn.fetch(await this.authorize(request, audience, bound));
        };
    }

    /** Create an organization the person owns in their region, as the command line does. */
    async organize(handle: string, name: string): Promise<Identifier<"account">> {
        const created = await this.client(accountPackage).account.create({
            scope: this.id,
            handle,
            name,
            kind: "shared",
            region: Region.reference(this.#signIn.regionId),
        });

        return created.id;
    }

    /** Read the client's tokens, refreshed once the access token expires (RFC 6749). */
    tokens(): Promise<TokenSet> {
        // refresh expired tokens once, as every caller waits on the same refresh
        const current = this.#client;
        const refreshing = (async () => {
            const tokens = await current;
            if (tokens.expiresAt > this.#signIn.environment.clock.now()) {
                return tokens;
            }

            return await this.#signIn.issuer.refresh(this.clientId, TokenSet.refreshToken(tokens));
        })();
        this.#client = refreshing;

        // forget a refused refresh, keeping the tokens before it for the next caller
        refreshing.catch(() => {
            if (this.#client === refreshing) {
                this.#client = current;
            }
        });

        return refreshing;
    }

    /** Read the person's sign-in with the client's current tokens, as a template stores it. */
    async record(): Promise<PersonSignIn> {
        const tokens = await this.tokens();

        return {
            id: this.id,
            email: this.email,
            handle: this.handle,
            clientId: this.clientId,
            tokens,
        };
    }

    /** Read the client's current access token as the subject token it exchanges. */
    async token(): Promise<SubjectToken> {
        const { accessToken } = await this.tokens();

        return { token: accessToken, type: ACCESS_TOKEN_TYPE };
    }

    /** Exchange the person's token for a package's, reusing it as clients do. */
    async exchange(audience: PackageId, bound: TokenBinding = {}): Promise<TestToken> {
        // reuse a token for the package and binding, else exchange one
        const key = JSON.stringify([audience, bound]);
        const now = this.#signIn.environment.clock.now();
        const accessToken = await this.#tokens.token(key, now, async () => {
            const exchanged = await this.#signIn.issuer.exchange(
                await this.token(),
                audience,
                bound,
            );

            return exchanged.accessToken;
        });

        // read its expiry from its claims
        const { exp } = Jwt.claims(accessToken);

        return { accessToken, expiresAt: present(exp, "the token's expiry") * SECOND_MILLISECONDS };
    }
}

/** Make a free handle for a person or an account a test creates. */
export function freshHandle(environment: UuidEnvironment): string {
    return `account-${Identifier.create("account", environment).slice(-12)}`;
}
