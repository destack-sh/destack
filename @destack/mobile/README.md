# @destack/mobile

Open Destack on a phone.

## Overview

`@destack/mobile` is Destack's phone app: a web view on the person's Home, with a sign-in for the app alone.
`apple/` is the app for iPhone and iPad, written in Swift.

| Folder | Content |
| --- | --- |
| `apple/Destack` | The `Screen`, which signs a person in and shows a `Page` or a `Cover`. |
| `apple/DestackClient` | The `Client`, with the `Issuer`, the `Keychain`, the `Universe` and the `Device`. |
| `apple/DestackClientTests` | The tests of the client, which run in the app for the Keychain. |
| `apple/DestackUITests` | The tests that use the app as a person does. |
| `case` | The cases that the app of every platform passes, such as where each address opens. |

## Reference

### Sign-in

1. The app shows the sign-in page of the issuer, which returns to `https://destack.app/mobile/callback`.
   A provider such as Google opens in a sheet of the system, and returns to the page.
2. The app stores the refresh token in the Keychain.
3. The app opens a session for its web view at `/oauth/sign-in/client`, and again when a page requires a sign-in.
   Each time the app sends the name, model, system and version, which Home shows in the list of devices.
4. The server ends the client of the device when a person signs out, on the device or from another one.
   The page then requires a sign-in, the issuer refuses the login, and the app removes the login and all stored pages and changes.
5. The app renews the login when a person opens the app or returns to the app.
   An expired login, a failing issuer and a lost connection leave the stored pages and changes.
6. The first start of an installation removes the login that the Keychain stored for a deleted installation.

### Links

The app opens the links to `destack.app` that a person taps in other apps.
`Universe.route` reads where each address opens: in the page, in the sign-in, in a provider's sheet or in another app.

### Windows

A window that a page opens with a size, such as the page to connect an account, shows in a sheet over the page.
A provider's sign-in opens in a sheet of the system with Safari's sessions, as providers such as Google refuse web views.
Once the provider returns to a page of `destack.app` or to the issuer, the app loads the page in the window.
All other windows of the universe open in place of the page, and other sites open in Safari.

### Universe

`apple/Config/Destack.xcconfig` declares the universe and its domains.
A build for a local universe overrides `DESTACK_UNIVERSE`, `DESTACK_HOME` and `DESTACK_SPACE`, and removes `WKAppBoundDomains` from the built property list.
The sign-in then returns to `app.destack.mobile:/callback`.
WebKit reads each `.localhost` name as a site of its own, so add `NSCrossWebsiteTrackingUsageDescription` to the built property list and allow cross-website tracking in the app's settings, as `SimulatorTests` does.
Offline use requires `WKAppBoundDomains`, and with the domains WebKit drops the cookies that the app stores for `.localhost` names.
To test offline locally, sign in with a build without the domains, then install a build with the domains over it.

### TestFlight

The `Mobile` workflow checks the format and tests the client at each change.
Start the workflow by hand on `main` to upload the app for internal testers.
