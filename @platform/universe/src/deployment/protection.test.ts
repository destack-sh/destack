import { expect, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PROTECTED_RESOURCE_TYPES, Root } from "./root.ts";

/** Root directory of OpenTofu deployment definitions. */
const DEPLOYMENT_DIRECTORY = dirname(fileURLToPath(import.meta.url));

/** Intentionally disposable cache buckets that do not hold durable user or platform data. */
const DISPOSABLE_RESOURCES: ReadonlySet<string> = new Set([
    "roots/global/ci.tf:cloudflare_r2_bucket.ci",
]);

/** Extract every top-level `resource "<type>" "<name>" { ... }` block with balanced braces. */
function resourceBlocks(
    source: string,
): readonly { readonly type: string; readonly name: string; readonly body: string }[] {
    // scan for resource headers and match their closing brace by nesting depth
    const header = /^resource\s+"([^"]+)"\s+"([^"]+)"\s*\{/gmu;
    const blocks: { readonly type: string; readonly name: string; readonly body: string }[] = [];
    for (let match = header.exec(source); match !== null; match = header.exec(source)) {
        const type = match[1] ?? "";
        const name = match[2] ?? "";
        let depth = 1;
        let index = match.index + match[0].length;
        while (index < source.length && depth > 0) {
            const character = source[index];
            if (character === "{") {
                depth += 1;
            } else if (character === "}") {
                depth -= 1;
            }
            index += 1;
        }
        blocks.push({ type, name, body: source.slice(match.index, index) });
    }

    return blocks;
}

test("protect every stateful deployment resource", async () => {
    // read every .tf file under roots/ and modules/ and check each stateful resource block
    const { files } = testHost();
    const entries = await files.readDirectory(DEPLOYMENT_DIRECTORY, { recursive: true });
    const tfFiles = entries
        .filter(
            (entry) =>
                entry.kind === "file" &&
                entry.name.endsWith(".tf") &&
                !entry.name.includes(".terraform"),
        )
        .map((entry) => entry.name)
        .toSorted();

    const unprotected: string[] = [];
    let checkedCount = 0;
    for (const relativePath of tfFiles) {
        const source = await files.readTextFile(join(DEPLOYMENT_DIRECTORY, relativePath));
        for (const block of resourceBlocks(source)) {
            if (!PROTECTED_RESOURCE_TYPES.has(block.type)) {
                continue;
            }
            const location = `${relativePath}:${block.type}.${block.name}`;
            if (DISPOSABLE_RESOURCES.has(location)) {
                continue;
            }
            checkedCount += 1;
            const hasPreventDestroy = /prevent_destroy\s*=\s*(?:true|var\.is_protected)\b/u.test(
                block.body,
            );
            if (!hasPreventDestroy) {
                unprotected.push(location);
            }
        }
    }

    expect({ unprotected, hasProtectedResources: checkedCount >= 6 }).toEqual({
        unprotected: [],
        hasProtectedResources: true,
    });
});

test("refuse plans destroying protected resources", () => {
    // allow moved keys (no-op) and forgotten R2 buckets (forget)
    expect(() =>
        Root.checkPlan({
            resource_changes: [
                {
                    address: "module.region.module.kms.aws_kms_key.root",
                    previous_address: "module.kms.aws_kms_key.root",
                    type: "aws_kms_key",
                    change: { actions: ["no-op"] },
                },
                {
                    address: "cloudflare_r2_bucket.region",
                    type: "cloudflare_r2_bucket",
                    change: { actions: ["forget"] },
                },
            ],
        }),
    ).not.toThrow();

    // refuse a deleted KMS key and a replaced RDS instance, listing both addresses
    expect(() =>
        Root.checkPlan({
            resource_changes: [
                {
                    address: "module.kms.aws_kms_key.root",
                    type: "aws_kms_key",
                    change: { actions: ["delete"] },
                },
                {
                    address: "module.database.aws_db_instance.database",
                    type: "aws_db_instance",
                    change: { actions: ["delete", "create"] },
                },
            ],
        }),
    ).toThrow(
        "refusing plan that deletes or replaces protected resources: 'module.kms.aws_kms_key.root (delete), module.database.aws_db_instance.database (delete,create)'",
    );
});
