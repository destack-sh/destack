// load the Reflect metadata polyfill the passkey library requires, before any module of the bundle
import "reflect-metadata";
import { BucketBlobStorage } from "@destack/bucket/blob";
import { S3Client, S3Location } from "@destack/bucket/s3";
import { BuildLayer, type AssetBinding } from "@destack/package/manifest";
import type { DurableObjectNamespace } from "@destack/db/cloudflare";
import { connectPostgres, PostgresPool } from "@destack/db/postgres";
import { Envelope, EnvelopeConfiguration, UNIVERSE_OWNER } from "@destack/identity/aws";
import { MailSender } from "@destack/email/sender";
import { UniverseOrigin } from "@destack/account/address";
import { ProviderClients } from "@destack/account/better-auth";
import { type DurableObjectState, DurableObjectWorkload } from "@destack/object/cloudflare";
import type { Alarm } from "@destack/db/database";
import { CallKey, CallError } from "@destack/object";
import { TelemetryScope } from "@destack/telemetry";
import { DistributionManifest, PackageVersion } from "@destack/package";
import { WorkerdDistribution } from "@destack/package/workerd";
import { UNIVERSE_SCHEMA, Universe, UniverseDefinition } from "../universe/index.ts";
import universePackage from "../package.ts";
import { CONNECTING_IP_HEADER, WorkerdEnvironment } from "@destack/environment/workerd";

/** The name of the one object running the universe. */
const OBJECT_NAME = "universe";

/** The prefix of the universe's blobs, with its call events' segments, in its files bucket. */
const BLOBS_PREFIX = "blobs/";

/** The bindings of the universe's Worker. */
export interface UniverseBindings {
    /** The namespace of the one object running the universe. */
    readonly INSTANCE: DurableObjectNamespace;
    /** The account database through Hyperdrive. */
    readonly DATABASE: { readonly connectionString: string };
    /** The releases the Worker version ships, a build layer in its static assets. */
    readonly RELEASES: AssetBinding;
    /** The universe's bucket, an S3 location in its region, as `S3Location` JSON. */
    readonly DESTACK_BUCKET: string;
    /** The universe's address, as `UniverseOrigin` JSON. */
    readonly DESTACK_UNIVERSE: string;
    /** The location hint starting the object near its database, such as weur. */
    readonly DESTACK_LOCATION: string;
    /** How the universe's root keys are sealed, as `EnvelopeConfiguration` JSON. */
    readonly DESTACK_ENVELOPE: string;
    /** The universe's root keys, sealed as its envelope says. */
    readonly DESTACK_ROOT_KEY: string;
    /** Where sign-in mail goes, as `MailSender` JSON. */
    readonly DESTACK_MAIL: string;
    /** The applications at the sign-in providers, as `ProviderClients` JSON. */
    readonly DESTACK_PROVIDERS: string;
    /** The Worker's AWS access key: decrypting its root keys, sending mail, keeping its files. */
    readonly AWS_ACCESS_KEY_ID: string;
    /** The secret of the Worker's AWS access key. */
    readonly AWS_SECRET_ACCESS_KEY: string;
}

/** The one object running the universe, its controllers woken by the object's alarm. */
export class DurableObjectUniverse extends DurableObjectWorkload {
    /** The connections to the database. */
    readonly #pool: PostgresPool;

    /** Start the universe before the object takes any event. */
    constructor(state: DurableObjectState, bindings: UniverseBindings) {
        // start with a pool of the object's own, which connects at its first statement
        const environment = WorkerdEnvironment.system;
        const pool = new PostgresPool(bindings.DATABASE.connectionString, environment);
        super(
            state,
            (alarm) => pool.closeAfter(() => DurableObjectUniverse.#start(bindings, pool, alarm)),
            environment,
        );
        this.#pool = pool;
    }

    /** Serve a request, then close its connections to the database. */
    override fetch(request: Request): Promise<Response> {
        return this.#pool.closeAfter(() => super.fetch(request));
    }

    /** Start the universe over the Worker's bindings, waking its controllers by the alarm. */
    static async #start(bindings: UniverseBindings, pool: PostgresPool, alarm: Alarm) {
        // open the migrated database, the root keys through their envelope and the universe's own mail sender
        const environment = WorkerdEnvironment.system;
        const database = await connectPostgres(pool, Universe.database, {
            writers: "sole",
            environment,
            schema: UNIVERSE_SCHEMA,
        });
        const credentials = {
            accessKeyId: bindings.AWS_ACCESS_KEY_ID,
            secretAccessKey: bindings.AWS_SECRET_ACCESS_KEY,
        };
        const envelope = new Envelope(
            EnvelopeConfiguration.parse(JSON.parse(bindings.DESTACK_ENVELOPE)),
            UNIVERSE_OWNER,
            credentials,
            environment,
        );
        const keyring = await envelope.keyring(bindings.DESTACK_ROOT_KEY, environment);
        const key = CallKey.of(keyring, environment.crypto);
        const mail = MailSender.transport(MailSender.parse(JSON.parse(bindings.DESTACK_MAIL)), {
            credentials: async () => credentials,
            print: (text) => WorkerdEnvironment.print(text),
            environment,
        });

        // open the universe's files over S3
        const files = S3Client.of(
            { location: S3Location.parse(JSON.parse(bindings.DESTACK_BUCKET)), credentials },
            environment,
        );

        // read the declaration the deploy supplied, then start the universe, calling the machines and forges,
        //  and capture the failures no request answers on the environment's telemetry
        const instruments = TelemetryScope.of(
            PackageVersion.of(universePackage),
            environment.telemetry,
        );
        const declared: { readonly default: unknown } = await import("destack:universe");
        const universe = await Universe.start({
            distribution: DistributionManifest.releases(
                await WorkerdDistribution.read(),
                "workerd",
            ),
            layer: await BuildLayer.assets(bindings.RELEASES, environment),
            definition: UniverseDefinition.parse(declared.default),
            origin: UniverseOrigin.of(
                UniverseOrigin.schema.parse(JSON.parse(bindings.DESTACK_UNIVERSE)),
            ),
            database,
            keyring,
            callKey: () => key,
            mailCode: async ({ address, code, link }) =>
                await mail.send({
                    to: address,
                    subject: "Sign in",
                    text: `${code}\n${link.href}`,
                    key: code,
                    date: environment.clock.now(),
                }),
            providers: ProviderClients.parse(JSON.parse(bindings.DESTACK_PROVIDERS)),
            blobs: new BucketBlobStorage(files, BLOBS_PREFIX, environment, { kind: "file" }),
            ipAddress: { ipAddressHeaders: [CONNECTING_IP_HEADER] },
            environment,
            alarm,
            report: (error) => instruments.captureException(error, { isEscaped: true }),
        });

        return {
            fetch: (request: Request) => universe.fetch(request),
            alarm: (deadline: number) => universe.idle(deadline),
            sockets: universe.connections.host,
        };
    }
}

/** The universe Worker's handler, handing every request to the one object running the universe. */
export default {
    /** Answer a request in the universe's object, started near its database. */
    async fetch(request: Request, bindings: UniverseBindings): Promise<Response> {
        // find the one object
        const id = bindings.INSTANCE.idFromName(OBJECT_NAME);
        const object = bindings.INSTANCE.get(id, { locationHint: bindings.DESTACK_LOCATION });

        // answer in it within the request's span, a thrown failure as a refusal with its trace
        const { handler, telemetry } = WorkerdEnvironment.system;

        return await handler.answer(request, WorkerdEnvironment.peer(request), (traced) =>
            object
                .fetch(handler.forward(traced))
                .catch((error: unknown) => CallError.response(error, telemetry)),
        );
    },
};
