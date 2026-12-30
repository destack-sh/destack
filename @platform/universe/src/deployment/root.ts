import { basename, resolve } from "node:path";
import type { Environment, HostCapability } from "@destack/environment";
import { CloudflareCredentials } from "../cloudflare/credential.ts";
import type { EnvelopeConfiguration } from "@destack/identity/aws";
import type { S3Location } from "@destack/bucket/s3";
import { schema } from "@destack/schema";
import { REGIONS } from "../platform/index.ts";

/** Stateful resource types whose deletion or replacement `Root.operate` always refuses. */
export const PROTECTED_RESOURCE_TYPES: ReadonlySet<string> = new Set([
    "aws_kms_key",
    "aws_kms_replica_key",
    "aws_db_instance",
    "aws_s3_bucket",
    "aws_ebs_volume",
    "aws_secretsmanager_secret",
    "cloudflare_r2_bucket",
]);

/** Minimal schema of `tofu show -json <plan>` needed to guard stateful resources. */
const PlanDocument = schema.looseObject({
    resource_changes: schema
        .array(
            schema.looseObject({
                address: schema.string(),
                type: schema.string(),
                change: schema.looseObject({
                    actions: schema.array(schema.string()),
                }),
            }),
        )
        .default([]),
});

/** The release package's directory. */
export const ROOT = resolve(import.meta.dirname, "../..");

/** The variables of this process every tool runs with: its user, paths, language and CI. */
const HOST_VARIABLES: ReadonlySet<string> = new Set([
    "HOME",
    "PATH",
    "TMPDIR",
    "LANG",
    "LC_ALL",
    "USER",
    "CI",
]);

/** The prefixes of the variables OpenTofu and its AWS provider read. */
export const TOFU_VARIABLES = ["TF_", "AWS_"] as const;

/** The prefixes of the variables wrangler reads beside the deployment's credentials. */
export const WRANGLER_VARIABLES = ["WRANGLER_", "CLOUDFLARE_ACCOUNT_ID", "MINIFLARE_"] as const;

/** A universe or region root's outputs for its Worker, as `tofu output -json` prints them. */
const WorkerOutputs = schema.object({
    kms_region: output(schema.string().min(1)),
    kms_key_arn: output(schema.string().min(1)),
    access_key_id: output(schema.string().min(1)),
    secret_access_key: output(schema.string().min(1)),
});

/** The outputs of a universe root, as `tofu output -json` prints them. */
const UniverseOutputs = WorkerOutputs.extend({
    account: output(schema.string().min(1)),
    server: output(
        schema.object({
            host: schema.string().min(1),
            user: schema.string().min(1),
            password: schema.string().min(1),
            authority: schema.string().min(1),
        }),
    ),
    maintenance: output(schema.string().min(1)),
    files: output(schema.string().min(1)),
    files_region: output(schema.string().min(1)),
});

/** The outputs of a region root, as `tofu output -json` prints them. */
const RegionOutputs = WorkerOutputs.extend({
    account: output(schema.string().min(1)),
    bucket: output(schema.string().min(1)),
    host: output(schema.string().min(1)),
});

/** An access key and its secret, as AWS and R2's S3 API sign with them. */
export interface AccessKey {
    /** The access key's identifier. */
    readonly accessKeyId: string;
    /** The secret it signs with. */
    readonly secretAccessKey: string;
}

/** What a root provisions for its Worker: its root keys' KMS key and its one AWS access key. */
export interface WorkerOutputs {
    /** The envelope of the KMS key sealing the Worker's root keys. */
    readonly envelope: EnvelopeConfiguration;
    /** The Worker's access key: decrypting its own keys, sending mail, keeping its bucket. */
    readonly access: AccessKey;
}

/** The universe's database server, as Hyperdrive reaches it. */
export interface DatabaseServer {
    /** The server's host. */
    readonly host: string;
    /** The user Hyperdrive connects as. */
    readonly user: string;
    /** The user's password. */
    readonly password: string;
    /** The mTLS certificate authority Hyperdrive verifies the server's certificate against. */
    readonly authority: string;
}

/** What an applied universe root provisions. */
export interface UniverseOutputs extends WorkerOutputs {
    /** The Cloudflare account running the universe Worker. */
    readonly account: string;
    /** The universe's database server. */
    readonly server: DatabaseServer;
    /** The Hyperdrive configuration the deploy creates the universe's database through. */
    readonly maintenance: string;
    /** The S3 bucket keeping the universe's files: its call events' segments and its blobs. */
    readonly files: S3Location;
}

/** What an applied region root provisions. */
export interface RegionOutputs extends WorkerOutputs {
    /** The Cloudflare account running the machine Worker. */
    readonly account: string;
    /** The region's bucket, keyed by owner. */
    readonly bucket: string;
    /** The managed machine's host, which its Worker's routes answer. */
    readonly host: string;
}

/** The roots every universe shares: the platform's identities and its global infrastructure. */
export const SHARED_ROOTS = ["access", "global"] as const;

/** An action over one deployment's state, plans and credentials, OpenTofu's verbs. */
export type RootAction = "init" | "diff" | "deploy";

/** An OpenTofu root: infrastructure managed apart from the others. */
export class Root {
    /** The deployment path within its universe. */
    readonly name: string;
    /** The OpenTofu root directory. */
    readonly directory: string;
    /** The variable arguments: the deployment's variable file. */
    readonly variables: readonly string[];
    /** The remote state object key. */
    readonly state: string;
    /** The isolated OpenTofu working directory. */
    readonly cache: string;
    /** The host the tools run on. */
    readonly environment: Environment<HostCapability>;

    /** Select the platform's identities, the global infrastructure, or one universe and scope. */
    constructor(selection: readonly string[], environment: Environment<HostCapability>) {
        // select a shared root, or one universe and scope
        const [universe, scope] = selection;
        if (selection.length === 1 && Root.isShared(universe)) {
            this.name = universe;
            this.directory = resolve(ROOT, "src/deployment/roots", universe);
            this.state = `${universe}.tfstate`;
        }
        // select one universe and scope
        else if (
            selection.length === 2 &&
            universe === "production" &&
            (scope === "universe" || REGIONS.some((region) => region.code === scope))
        ) {
            this.name = `${universe}/${scope}`;
            this.directory = resolve(
                ROOT,
                "src/deployment/roots",
                scope === "universe" ? "universe" : "region",
            );
            this.state = `${universe}/${scope}.tfstate`;
        }
        // refuse anything else
        else {
            const scopes = ["universe", ...REGIONS.map((region) => region.code)];
            throw new Error(
                `select '${SHARED_ROOTS.join(", ")}', or production followed by '${scopes.join("|")}'`,
            );
        }

        // derive paths after validating the deployment selection
        this.variables = [`-var-file=${resolve(ROOT, "deployment", `${this.name}.tfvars`)}`];
        this.cache = resolve(ROOT, ".terraform", this.name);
        this.environment = environment;
    }

    /** Report whether a name selects a root every universe shares. */
    static isShared(name: string | undefined): name is (typeof SHARED_ROOTS)[number] {
        return SHARED_ROOTS.some((shared) => shared === name);
    }

    /** List a universe's roots in dependency order: global, the universe, then each region. */
    static all(universe: string, environment: Environment<HostCapability>): Root[] {
        const scopes = ["universe", ...REGIONS.map((region) => region.code)];

        return [["global"], ...scopes.map((scope) => [universe, scope])].map(
            (selection) => new Root(selection, environment),
        );
    }

    /** Validate the access root and each production root, without opening remote state. */
    static async validate(environment: Environment<HostCapability>): Promise<void> {
        // share one OpenTofu provider cache across every root so providers download once
        const pluginCache =
            environment.process.variables["TF_PLUGIN_CACHE_DIR"] ??
            resolve(ROOT, ".terraform", "plugin-cache");
        await environment.files.mkdir(pluginCache, { recursive: true });
        const deployments = [
            new Root(["access"], environment),
            ...Root.all("production", environment),
        ];
        const inherited = Root.inherited(environment.process.variables, TOFU_VARIABLES);
        const variablesFor = (deployment: Root) => ({
            ...inherited,
            TF_PLUGIN_CACHE_DIR: pluginCache,
            TF_DATA_DIR: resolve(ROOT, ".terraform", "check", basename(deployment.directory)),
        });

        // initialize each unique root directory once sequentially to populate the shared plugin cache
        const unique = new Map<string, Root>();
        for (const deployment of deployments) {
            if (!unique.has(deployment.directory)) {
                unique.set(deployment.directory, deployment);
            }
        }
        const initialization = ["init", "-backend=false", "-input=false", "-lockfile=readonly"];
        for (const deployment of unique.values()) {
            const directory = `-chdir=${deployment.directory}`;
            await Root.execute(
                "tofu",
                [directory, ...initialization, ...deployment.variables],
                variablesFor(deployment),
                environment,
            );
        }

        // validate every deployment in parallel against its initialized root directory
        await Promise.all(
            deployments.map((deployment) =>
                Root.execute(
                    "tofu",
                    [`-chdir=${deployment.directory}`, "validate", ...deployment.variables],
                    variablesFor(deployment),
                    environment,
                ),
            ),
        );
    }

    /** Format every root, or check their formatting. */
    static async format(isChecking: boolean, environment: Environment<"process">): Promise<void> {
        const check = isChecking ? ["-check"] : [];
        await Root.execute(
            "tofu",
            ["fmt", ...check, "-recursive", "src", "deployment"],
            Root.inherited(environment.process.variables, TOFU_VARIABLES),
            environment,
        );
    }

    /** Read the variables a tool runs with: the host's and those of its prefixes. */
    static inherited(
        variables: Readonly<Record<string, string | undefined>>,
        prefixes: readonly string[],
    ): Record<string, string> {
        // leave out every other variable, such as the root key and the company's tokens
        return Object.fromEntries(
            Object.entries(variables).flatMap(([name, value]) =>
                value !== undefined &&
                (HOST_VARIABLES.has(name) || prefixes.some((prefix) => name.startsWith(prefix)))
                    ? [[name, value]]
                    : [],
            ),
        );
    }

    /** Execute a tool in the stack root with inherited output, refusing a failed run. */
    static async execute(
        tool: string,
        arguments_: readonly string[],
        variables: Readonly<Record<string, string>>,
        environment: Environment<"process">,
    ): Promise<void> {
        // run the tool with the terminal's streams
        const command = environment.process.spawn([tool, ...arguments_], {
            workingDirectory: ROOT,
            variables,
            stdin: "inherit",
            stdout: "inherit",
            stderr: "inherit",
        });
        const status = await command.exited;

        // refuse a run a signal ended or that failed
        if (command.signal !== undefined) {
            throw new Error(`'${tool}' terminated by '${command.signal}'`);
        } else if (status !== 0) {
            throw new Error(`'${tool}' exited with ${status}`);
        }
    }

    /** Read an environment variable the operator sets, refusing an absent or empty one. */
    static required(name: string, environment: Environment<"process">): string {
        const value = environment.process.variables[name];
        if (value === undefined || value === "") {
            throw new Error(`'${name}' is required`);
        }

        return value;
    }

    /** Read an applied universe root's outputs. */
    async universe(variables: Readonly<Record<string, string>>): Promise<UniverseOutputs> {
        const parsed = UniverseOutputs.parse(await this.#outputs(variables));
        const region = parsed.files_region.value;

        return {
            account: parsed.account.value,
            server: parsed.server.value,
            maintenance: parsed.maintenance.value,
            files: {
                endpoint: new URL(`https://s3.${region}.amazonaws.com`),
                bucket: parsed.files.value,
                region,
            },
            ...workerOf(parsed),
        };
    }

    /** Read an applied region root's outputs. */
    async region(variables: Readonly<Record<string, string>>): Promise<RegionOutputs> {
        const parsed = RegionOutputs.parse(await this.#outputs(variables));

        return {
            account: parsed.account.value,
            bucket: parsed.bucket.value,
            host: parsed.host.value,
            ...workerOf(parsed),
        };
    }

    /** Refuse a plan that deletes or replaces any protected stateful resource. */
    static checkPlan(plan: unknown): void {
        // inspect every planned resource change for delete or replace actions on stateful types
        const parsed = PlanDocument.parse(plan);
        const endangered = parsed.resource_changes
            .filter(
                (change) =>
                    PROTECTED_RESOURCE_TYPES.has(change.type) &&
                    change.change.actions.includes("delete"),
            )
            .map((change) => `${change.address} (${change.change.actions.join(",")})`);
        if (endangered.length > 0) {
            throw new Error(
                `refusing plan that deletes or replaces protected resources: '${endangered.join(", ")}'`,
            );
        }
    }

    /** Initialize the deployment, then plan it, or apply the reviewed plan. */
    async operate(action: RootAction): Promise<void> {
        // select deployment-specific state, plans and credentials
        const { environment } = this;
        const variables = await this.initialize();
        const directory = `-chdir=${this.directory}`;

        // plan, and apply only the reviewed plan for this deployment
        if (action !== "init") {
            const planDirectory = await environment.files.makeTemporaryDirectory("plan-", {
                directory: this.cache,
            });
            const plan = resolve(planDirectory, "deployment.tfplan");
            const options = ["-input=false", "-lock-timeout=60s"];
            try {
                await Root.execute(
                    "tofu",
                    [directory, "plan", ...options, ...this.variables, `-out=${plan}`],
                    variables,
                    environment,
                );

                // inspect the plan JSON on both diff and deploy, refusing any deletion or replacement
                Root.checkPlan(await this.#showPlan(plan, variables));
                if (action === "deploy") {
                    const isConfirmed =
                        environment.process.variables["CI"] === "true" ||
                        confirm(`Apply ${this.name}?`);
                    if (!isConfirmed) {
                        throw new Error("deployment cancelled");
                    }
                    await Root.execute(
                        "tofu",
                        [directory, "apply", ...options, plan],
                        variables,
                        environment,
                    );
                }
            } finally {
                // remove the plan, which has the deployment's sensitive values
                await environment.files.remove(planDirectory, { recursive: true, force: true });
            }
        }
    }

    /** Render a saved binary OpenTofu plan as JSON for pre-apply inspection. */
    async #showPlan(plan: string, variables: Readonly<Record<string, string>>): Promise<unknown> {
        // run tofu show -json against the saved plan file
        const command = this.environment.process.spawn(
            ["tofu", `-chdir=${this.directory}`, "show", "-json", plan],
            { workingDirectory: ROOT, variables, stdout: "pipe", stderr: "pipe" },
        );
        const ran = await command.output();
        const decoder = new TextDecoder();
        if (ran.code !== 0) {
            throw new Error(`tofu show of '${this.name}' failed: '${decoder.decode(ran.stderr)}'`);
        }

        return JSON.parse(decoder.decode(ran.stdout));
    }

    /** Initialize the root against its remote state, answering its tools' variables. */
    async initialize(): Promise<Readonly<Record<string, string>>> {
        // run the tools with the resolved credentials and the deployment's own cache
        const { environment } = this;
        const resolved = await CloudflareCredentials.resolve(environment);
        const variables = {
            ...Root.inherited(environment.process.variables, TOFU_VARIABLES),
            ...resolved.environment,
            TF_DATA_DIR: this.cache,
        };
        await environment.files.mkdir(this.cache, { recursive: true, mode: 0o700 });

        // write the state credentials to a fresh private backend file, its mode set at creation
        const backend = resolve(this.cache, "state.tfbackend");
        await environment.files.remove(backend, { force: true });
        await environment.files.writeTextFile(
            backend,
            Object.entries(resolved.backend)
                .map(([name, value]) => `${name} = ${JSON.stringify(value)}\n`)
                .join(""),
            { mode: 0o600 },
        );
        await Root.execute(
            "tofu",
            [
                `-chdir=${this.directory}`,
                "init",
                "-input=false",
                "-reconfigure",
                "-lockfile=readonly",
                ...this.variables,
                `-backend-config=key=${this.state}`,
                `-backend-config=${backend}`,
            ],
            variables,
            environment,
        );

        return variables;
    }

    /** Read every output of the applied root as JSON, sensitive ones included. */
    async #outputs(variables: Readonly<Record<string, string>>): Promise<unknown> {
        // run the tool, keeping its output and diagnostics
        const command = this.environment.process.spawn(
            ["tofu", `-chdir=${this.directory}`, "output", "-json"],
            { workingDirectory: ROOT, variables, stdout: "pipe", stderr: "pipe" },
        );
        const ran = await command.output();
        const decoder = new TextDecoder();

        // refuse a failed run
        if (ran.code !== 0) {
            throw new Error(
                `tofu output of '${this.name}' failed: '${decoder.decode(ran.stderr)}'`,
            );
        }

        return JSON.parse(decoder.decode(ran.stdout));
    }
}

/** Read what a root provisions for its Worker: its key's envelope and its access key. */
function workerOf(parsed: schema.Infer<typeof WorkerOutputs>): WorkerOutputs {
    return {
        envelope: {
            kind: "aws-kms",
            region: parsed.kms_region.value,
            keyId: parsed.kms_key_arn.value,
        },
        access: {
            accessKeyId: parsed.access_key_id.value,
            secretAccessKey: parsed.secret_access_key.value,
        },
    };
}

/** Describe one output as `tofu output -json` prints it: its sensitivity, type and value. */
function output<Value extends schema.Schema>(value: Value) {
    return schema.object({ sensitive: schema.boolean(), type: schema.unknown(), value });
}
