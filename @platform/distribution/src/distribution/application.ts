import { Profile } from "@destack/update/release";
import type { Environment } from "@destack/environment";
import { Version } from "@destack/schema";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { run } from "./command.ts";

/** Write the native configuration of the desktop app. */
export async function configureApplication(
    root: string,
    directory: string,
    profile: Profile,
    version: string,
    environment: Environment<"files" | "process" | "host">,
): Promise<string> {
    // give source the release it is on its way to, as installers take release numbers alone
    const bundled = Version.release(version);

    // write the property list
    const isMac = environment.host.os === "darwin";
    if (isMac) {
        const native = join(root, "dist/.native");
        const declaration = join(native, `${profile.applicationIdentifier}.plist`);
        await environment.files.mkdir(native, { recursive: true });
        await environment.files.writeTextFile(declaration, declareApplication(profile));

        return JSON.stringify({
            productName: profile.title,
            version: bundled,
            identifier: profile.applicationIdentifier,
            bundle: {
                icon: [
                    brand(`icon${profile.suffix}-macos.png`),
                    brand(`icon${profile.suffix}.icns`),
                ],
                macOS: { infoPlist: declaration },
            },
        });
    }

    // generate the native icon containers of other systems from the authored artwork
    const icons = join(directory, "icons");
    await environment.files.mkdir(icons, { recursive: true });
    const tauri = join(root, "@destack/desktop/node_modules/@tauri-apps/cli/tauri.js");
    await run(
        environment.process.executable,
        ["run", tauri, "icon", brand(`icon${profile.suffix}-rounded.svg`), "--output", icons],
        environment,
        root,
    );

    return JSON.stringify({
        productName: profile.title,
        version,
        identifier: profile.applicationIdentifier,
        bundle: {
            icon: [join(icons, "icon.png"), join(icons, "icon.ico")],
        },
    });
}

/**
 * Write the app's macOS property list.
 *
 * It registers the app's links and allows HTTP on localhost.
 */
function declareApplication(profile: Profile): string {
    return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>CFBundleURLTypes</key>
    <array>
        <dict>
            <key>CFBundleURLName</key>
            <string>${profile.applicationIdentifier}</string>
            <key>CFBundleURLSchemes</key>
            <array><string>${profile.command}</string></array>
        </dict>
    </array>
    <key>NSAppTransportSecurity</key>
    <dict>
        <key>NSExceptionDomains</key>
        <dict>
            <key>localhost</key>
            <dict>
                <key>NSExceptionAllowsInsecureHTTPLoads</key>
                <true/>
                <key>NSIncludesSubdomains</key>
                <true/>
            </dict>
        </dict>
    </dict>
</dict>
</plist>
`;
}

/** Resolve a file of the brand package's icon directory. */
function brand(file: string): string {
    return fileURLToPath(import.meta.resolve(`@platform/brand/icon/${file}`));
}
