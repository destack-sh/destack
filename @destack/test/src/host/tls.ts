import { join } from "node:path";
import type { Environment } from "@destack/environment";

/** A generated self-signed TLS server certificate, private key and client CA. */
export interface TestTls {
    /** The server certificate PEM text. */
    readonly cert: string;
    /** The server private key PEM text. */
    readonly key: string;
    /** The client CA certificate PEM text. */
    readonly ca: string;
    /** Path to the server certificate PEM file. */
    readonly certPath: string;
    /** Path to the server private key PEM file. */
    readonly keyPath: string;
    /** Path to the client CA certificate PEM file. */
    readonly caPath: string;
}

/** Generate a self-signed TLS certificate and client CA in a directory via openssl. */
export async function testTls(
    host: Environment<"files" | "process">,
    directory: string,
): Promise<TestTls> {
    // invoke openssl inside the target directory for both keys
    const openssl = async (...arguments_: string[]) => {
        const child = host.process.spawn(["openssl", ...arguments_], {
            workingDirectory: directory,
            stdout: "pipe",
            stderr: "pipe",
        });
        const output = await child.output();
        if (output.code !== 0) {
            throw new Error(new TextDecoder().decode(output.stderr));
        }
    };

    // generate the server certificate and the client CA certificate
    await openssl(
        "req",
        "-x509",
        "-newkey",
        "ec",
        "-pkeyopt",
        "ec_paramgen_curve:prime256v1",
        "-keyout",
        "server.key",
        "-out",
        "server.crt",
        "-days",
        "1",
        "-nodes",
        "-subj",
        "/CN=127.0.0.1",
    );
    await openssl(
        "req",
        "-x509",
        "-newkey",
        "ec",
        "-pkeyopt",
        "ec_paramgen_curve:prime256v1",
        "-keyout",
        "ca.key",
        "-out",
        "ca.crt",
        "-days",
        "1",
        "-nodes",
        "-subj",
        "/CN=origin-pull-ca",
    );

    // read the generated PEM files back
    const certPath = join(directory, "server.crt");
    const keyPath = join(directory, "server.key");
    const caPath = join(directory, "ca.crt");
    const [cert, key, ca] = await Promise.all([
        host.files.readTextFile(certPath),
        host.files.readTextFile(keyPath),
        host.files.readTextFile(caPath),
    ]);

    return { cert, key, ca, certPath, keyPath, caPath };
}
