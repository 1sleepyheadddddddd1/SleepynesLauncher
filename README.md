# SleepynesLauncher

A Minecraft launcher for Windows, for Java Edition and Bedrock. No ads, no tracking, and the source code is here so anyone can check what it does.

It's still in development, so expect some rough edges.

## Download

Get `SleepynesLauncher-Setup-<version>.exe` from the [latest release](https://github.com/1sleepyheadddddddd1/SleepynesLauncher/releases/latest) and run it.

If Windows says "Windows protected your PC", click **More info**, then **Run anyway**. You see this because the launcher isn't code-signed yet.

**You need:** Windows 10 or 11 (64-bit) and your own copy of Minecraft. Bedrock also needs a Microsoft account and Minecraft for Windows from the Microsoft Store.

## What it does

- **Profiles:** each one has its own Minecraft version, mod loader (Fabric, Forge or NeoForge), mods, memory and worlds.
- **Performance pack:** Sodium, Lithium, FerriteCore and more, set up for you on Fabric profiles.
- **Mod browser:** install and update mods from Modrinth, import `.mrpack` modpacks, and undo changes.
- **Servers:** see who's online, join in one click, or host your own Java or Bedrock server for friends.
- **Offline play:** a profile you've launched before also starts without internet.
- **Crash help:** explains common crashes and offers fixes.

Microsoft sign-in isn't switched on yet. For now, accounts work in singleplayer, on LAN and on offline-mode servers.

## Build it yourself

You need [Node.js](https://nodejs.org) 22.12 or newer.

```bash
npm ci
npm run dev        # start the launcher while you work on it
npm test           # unit tests
npm run test:smoke # tests of the real app (some need internet)
npm run dist       # build the installer into release/ (on Windows)
```

The launcher is in `apps/launcher`. What its window and its main process share is in `packages/shared`.

## Microsoft login setup

1. Register an app in the [Azure portal](https://portal.azure.com) for personal Microsoft accounts, and allow public client flows.
2. Ask Mojang to approve that app for the Minecraft API. Until they do, sign-in fails with error 403.
3. Put its **Application (client) ID** in `MS_CLIENT_ID` in `apps/launcher/src/main/config.ts`, or set `SLEEPYNES_MS_CLIENT_ID`. It isn't a secret.

Only release a version with the ID set **after** the approval. With it set, offline accounts need a Microsoft sign-in first, so with an unapproved ID nobody could play.

## Publishing a release

Installed launchers update themselves from the latest GitHub release, so these steps matter:

1. Raise `version` in `apps/launcher/package.json` and `packages/shared/package.json`, for example to `1.2.0`.
2. Run `npm test`, then `npm run dist`.
3. Sign the update. This needs the private key made by `release.mjs keygen`. Keep a backup of it and never commit it.

   ```bash
   node apps/launcher/scripts/release.mjs sign --repo 1sleepyheadddddddd1/SleepynesLauncher --notes "What's new"
   ```

4. Create a GitHub release with exactly the tag `v1.2.0`. The signed address contains the tag, so under any other tag the update can't be downloaded.
5. Upload `SleepynesLauncher-Setup-1.2.0.exe`, `update.json` and `update.json.sig` from `release/`.
6. Mark it as the latest release, then install it once yourself to check that Settings shows the right version.

---

NOT AN OFFICIAL MINECRAFT PRODUCT. NOT APPROVED BY OR ASSOCIATED WITH MOJANG OR MICROSOFT.
