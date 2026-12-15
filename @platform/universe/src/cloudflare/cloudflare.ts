import { resolve } from "node:path";
import { CHECKOUT, PlatformBuild, releaseVersion } from "@platform/distribution";
import { type PlatformRegion, REGIONS } from "../platform/index.ts";
import { LOCKED_RETENTION_DAYS } from "@destack/event";
import { present, schema } from "@destack/schema";
import { Custody, type CustodyEnvelopes } from "../deployment/custody.ts";
import { Deployment } from "../deployment/deployment.ts";
import { Root, type RegionOutputs, type UniverseOutputs } from "../deployment/root.ts";
import { CloudflareApi } from "./api.ts";
import { CloudflareCredentials } from "./credential.ts";
import { type Supply, UNIVERSE_DATABASE, WorkerScript } from "./script.ts";

/** The bytes of the bearer token the deploy calls the database Worker with, 256 bits. */
const TOKEN_BYTES = 32;

/** The status the database Worker answers once done, No Content (RFC 9110 15.3.5). */
const NO_CONTENT_STATUS = 204;

/** The port PostgreSQL listens on, as RDS serves it. */
const POSTGRES_PORT = 5432;

/** The seconds of a day. */
const DAY_SECONDS = 86_400;

/** The age after which R2 aborts an unfinished multipart upload, its default of a week. */
const UPLOAD_SECONDS = 7 * DAY_SECONDS;

/** The account's workers.dev subdomain. */
const Subdomain = schema.object({ subdomain: schema.string().min(1) }).strip();

/** The account's Hyperdrive configurations, by their id and name. */
const HyperdriveConfigurations = schema.array(
    schema.object({ id: schema.string().min(1), name: schema.string() }).strip(),
);

/** A Hyperdrive configuration, by its id. */
const HyperdriveConfiguration = schema.object({ id: schema.string().min(1) }).strip();

/** A deployment on Cloudflare: its roots, the custody record of its keys, and its Workers. */
export class Cloudflare {
    /** The deployment. */
    readonly deployment: Deployment;

    /** Run a deployment on Cloudflare. */
    constructor(deployment: Deployment) {
        this.deployment = deployment;
    }

    /** The directory of the asset layers, one directory per layer under its digest. */
    get assets(): string {
        return resolve(CHECKOUT, "target", this.deployment.name, "cloud");
    }

    /** Apply the roots in dependency order, then release the Workers onto them. */
    async deploy(isReset: boolean): Promise<void> {
        // apply every root in dependency order
        const { name, environment } = this.deployment;
        for (const root of Root.all(name, environment)) {
            await root.operate("deploy");
        }

        // release the Workers onto the applied roots
        await this.release(isReset);
    }

    /** Deploy the universe's and every managed machine's Workers, reset first if asked. */
    async release(isReset: boolean): Promise<void> {
        // read the operator, the roots' outputs and the custody record the operator sealed
        const { deployment } = this;
        const { environment } = deployment;
        const operator = Root.required("DESTACK_OPERATOR", environment);
        const { outputs, outputsOf } = await this.#outputs();
        const custody = await Custody.read(
            Custody.file(deployment.name),
            Cloudflare.#envelopes(outputs, outputsOf),
            environment,
        );

        // declare the universe over the record with the checkout's releases
        await using build = await PlatformBuild.build(CHECKOUT, environment, {
            version: releaseVersion(environment),
            mode: "release",
        });
        const definition = deployment.definition(operator, custody);

        // write the releases the Workers ship as their static assets
        const releases = await build.writeAssets(this.assets);
        deployment.scope.log.info("platform.assets.written", {
            "platform.release.count": build.readers.length,
        });

        // connect to the account
        const supply = await WorkerScript.supply(build, definition);
        const { environment: credentials } = await CloudflareCredentials.resolve(environment);
        const api = new CloudflareApi(
            outputs.account,
            credentials.CLOUDFLARE_API_TOKEN,
            environment,
        );
        const scripts = WorkerScript.all(deployment);

        // reset if asked: delete the scripts with their Durable Objects, then drop the database
        if (isReset) {
            for (const script of scripts.toReversed()) {
                await script.delete(api);
            }
            await this.#database(outputs, supply, api, "DELETE");
        }

        // create the universe's database, then point its Hyperdrive at it
        await this.#database(outputs, supply, api, "POST");
        const hyperdrive = await this.#hyperdrive(outputs, api);

        // lock and expire each region's locked packs
        for (const region of REGIONS) {
            await this.#bucket(region, outputsOf(region), api);
        }

        // deploy every script in order, the universe first and each machine before its tail
        const providers = deployment.providers((id) =>
            Root.required(Deployment.providerSecret(id), environment),
        );
        const planned = scripts.map((script) => {
            const { target } = script;
            const access =
                target.kind === "machine" || target.kind === "tail"
                    ? outputsOf(target.region).access
                    : outputs.access;

            return {
                script,
                configuration: script.configure(outputs, hyperdrive, outputsOf, releases),
                secrets: script.secrets(custody, access, providers),
            };
        });

        // create each script after a reset without its bindings first, as the scripts bind each other
        if (isReset) {
            for (const { script, configuration, secrets } of planned) {
                await script.deploy(WorkerScript.unbound(configuration), secrets, supply);
            }
        }

        // deploy every script with its bindings
        for (const { script, configuration, secrets } of planned) {
            await script.deploy(configuration, secrets, supply);
        }

        // check every deployed origin answers once it started, a tail answering none
        for (const script of scripts) {
            if (script.target.kind !== "tail") {
                const started = await script.waitReady();
                deployment.scope.log.info("platform.deployment.answered", {
                    "platform.script.name": script.name,
                    "platform.deployment.duration_ms": started,
                });
            }
        }
    }

    /** Seal the keys the custody record lacks under each root's KMS key. */
    async seal(print: (name: string, line: string) => void): Promise<void> {
        // seal as the operator, with the AWS key allowed to generate and encrypt under the roots' keys
        const { name, environment, scope } = this.deployment;
        const credentials = {
            accessKeyId: Root.required("AWS_ACCESS_KEY_ID", environment),
            secretAccessKey: Root.required("AWS_SECRET_ACCESS_KEY", environment),
            ...sessionToken(environment.process.variables["AWS_SESSION_TOKEN"]),
        };

        // seal the keys the record lacks under the applied roots' envelopes
        const { outputs, outputsOf } = await this.#outputs();
        const file = Custody.file(name);
        await Custody.seal(
            file,
            Cloudflare.#envelopes(outputs, outputsOf),
            credentials,
            environment,
        );
        scope.log.info("platform.custody.sealed", {
            "file.path": file,
        });
        print("custody", `commit ${file} before the next deploy`);
    }

    /** Create or drop the universe's database through a Worker bound to the maintenance one. */
    async #database(
        outputs: UniverseOutputs,
        supply: Supply,
        api: CloudflareApi,
        method: "POST" | "DELETE",
    ): Promise<void> {
        // deploy the Worker with a fresh bearer token
        const { environment, scope } = this.deployment;
        const script = new WorkerScript(this.deployment, { kind: "database" });
        const token = environment.random.bytes(TOKEN_BYTES).toHex();
        await script.deploy(
            script.database(outputs, UNIVERSE_DATABASE),
            { DESTACK_TOKEN: token },
            supply,
        );

        // call it on workers.dev, then delete it
        try {
            const { subdomain } = Subdomain.parse(await api.request("GET", "workers/subdomain"));
            const url = `https://${script.name}.${subdomain}.workers.dev/`;
            const response = await script.ask(url, {
                method,
                headers: { Authorization: `Bearer ${token}` },
            });

            // require the database created or dropped
            if (response.status !== NO_CONTENT_STATUS) {
                const body = await response.text();
                throw new Error(`'${script.name}' answered ${response.status}: '${body}'`);
            }
            scope.log.info("platform.database.changed", {
                "db.namespace": UNIVERSE_DATABASE,
                "http.request.method": method,
            });
        } finally {
            await script.delete(api);
        }
    }

    /** Create or update the universe's Hyperdrive configuration, answering its id. */
    async #hyperdrive(outputs: UniverseOutputs, api: CloudflareApi): Promise<string> {
        // describe the universe's database, with caching off and the server's certificate verified
        const { server } = outputs;
        const configuration = {
            name: `destack-${this.deployment.name}-universe`,
            origin: {
                scheme: "postgres",
                host: server.host,
                port: POSTGRES_PORT,
                database: UNIVERSE_DATABASE,
                user: server.user,
                password: server.password,
            },
            caching: { disabled: true },
            mtls: { ca_certificate_id: server.authority, sslmode: "verify-full" },
        };

        // update the configuration of that name, else create it
        const configurations = HyperdriveConfigurations.parse(
            await api.request("GET", "hyperdrive/configs"),
        );
        const existing = configurations.find((found) => found.name === configuration.name);
        const answer =
            existing === undefined
                ? await api.request("POST", "hyperdrive/configs", configuration)
                : await api.request("PUT", `hyperdrive/configs/${existing.id}`, configuration);

        return HyperdriveConfiguration.parse(answer).id;
    }

    /** Set a region bucket's lock and lifecycle rules for each lock class of its locked packs. */
    async #bucket(
        region: PlatformRegion,
        outputs: RegionOutputs,
        api: CloudflareApi,
    ): Promise<void> {
        // refuse deleting a locked pack for its class's days after upload
        const path = `r2/buckets/${outputs.bucket}`;
        const headers = { "cf-r2-jurisdiction": this.deployment.jurisdiction(region) };
        const lock = LOCKED_RETENTION_DAYS.map((days) => ({
            id: `locked-${days}d`,
            enabled: true,
            prefix: `locked/${days}d/`,
            condition: { type: "Age", maxAgeSeconds: days * DAY_SECONDS },
        }));
        await api.request("PUT", `${path}/lock`, { rules: lock }, headers);

        // delete locked packs a day after their lock ends
        const expiry = LOCKED_RETENTION_DAYS.map((days) => ({
            id: `expire-locked-${days}d`,
            enabled: true,
            conditions: { prefix: `locked/${days}d/` },
            deleteObjectsTransition: {
                condition: { type: "Age", maxAge: (days + 1) * DAY_SECONDS },
            },
        }));

        // abort unfinished uploads after a week
        const uploads = {
            id: "abort-uploads",
            enabled: true,
            conditions: { prefix: "" },
            abortMultipartUploadsTransition: { condition: { type: "Age", maxAge: UPLOAD_SECONDS } },
        };
        await api.request("PUT", `${path}/lifecycle`, { rules: [...expiry, uploads] }, headers);
    }

    /** Read the applied universe and region roots' outputs. */
    async #outputs(): Promise<{
        readonly outputs: UniverseOutputs;
        readonly outputsOf: (region: PlatformRegion) => RegionOutputs;
    }> {
        // read the universe root's outputs
        const { name, environment } = this.deployment;
        const universe = new Root([name, "universe"], environment);
        const outputs = await universe.universe(await universe.initialize());

        // read each region root's outputs
        const regions = new Map<string, RegionOutputs>();
        for (const region of REGIONS) {
            const root = new Root([name, region.code], environment);
            const variables = await root.initialize();
            regions.set(region.code, await root.region(variables));
        }
        const outputsOf = (region: PlatformRegion) =>
            present(regions.get(region.code), `the outputs of ${region.code}`);

        return { outputs, outputsOf };
    }

    /** List the KMS envelopes the custody record seals under: the universe's and each machine's. */
    static #envelopes(
        outputs: UniverseOutputs,
        outputsOf: (region: PlatformRegion) => RegionOutputs,
    ): CustodyEnvelopes {
        return {
            universe: outputs.envelope,
            machines: new Map(
                REGIONS.map((region) => [region.machine.id, outputsOf(region).envelope]),
            ),
        };
    }
}

/** Read an AWS session token of temporary credentials, none when unset. */
function sessionToken(token: string | undefined): { readonly sessionToken?: string } {
    return token === undefined || token === "" ? {} : { sessionToken: token };
}
