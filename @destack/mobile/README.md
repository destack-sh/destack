# @destack/mobile

Open Destack on a phone.

## Overview

`@destack/mobile` is Destack's phone app: a web view on the person's Home, with a sign-in for the app alone.
`apple/` is the app for iPhone and iPad, written in Swift.

| Folder | Content |
| --- | --- |
| `apple/App` | The window, the web view, the sign-in sheet and the downloads. |
| `apple/Client` | The universe, its issuer and the login in the Keychain. |
| `apple/ClientTest` | The tests of the client, which run in the app for the Keychain. |
| `apple/Test` | The tests that use the app as a person does. |

## Reference

### Sign-in

1. A private sheet of the system signs the person in at the issuer, which returns to `https://destack.app/mobile/callback`.
   iOS opens only the app that `destack.app` lists, so the issuer does not require consent.
2. The app stores the refresh token in the Keychain.
3. The app opens a session for its web view at `/oauth/sign-in/client`, and again when a page requires a sign-in.
   Each time the app sends the name, model, system and version, which Home shows in the list of devices.
4. Signing out in the web view also revokes the refresh token, which ends the phone's client and its sessions.
   The app then removes the login and all stored pages and changes.
5. The app renews the login when a person opens the app or returns to the app.
   A phone signed out from another device then removes the same.
   An expired login, a failing issuer and a lost connection leave the stored pages and changes.
6. The first start of an installation removes the login that the Keychain stored for a deleted installation.

### Universe

`apple/Destack.xcconfig` declares the universe and its domains.
A build for a local universe overrides `DESTACK_UNIVERSE`, `DESTACK_HOME` and `DESTACK_SPACE`, and removes `WKAppBoundDomains` from the built property list.
The sign-in then returns to `app.destack.mobile:/callback`.
Offline use requires `WKAppBoundDomains`, and with the domains WebKit drops the cookies that the app stores for `.localhost` names.
To test offline locally, sign in with a build without the domains, then install a build with the domains over it.

### TestFlight

The `Mobile` workflow archives the app on `main` and uploads the app for internal testers.
