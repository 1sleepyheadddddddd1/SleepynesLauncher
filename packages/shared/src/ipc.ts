import { z } from 'zod';
import { GameVersionId, InstallProfileId, McName, ModrinthId, NewsId, ProfileId, ServerAddress } from './primitives';
import { NewProfile, ProfilePatch, SettingsPatch } from './settings';

const none = z.tuple([]);

export const MOD_SORTS = ['relevance', 'downloads', 'follows', 'newest', 'updated'] as const;
export const ModSearchQuery = z.strictObject({
  query: z.string().max(100),
  categories: z.array(z.string().regex(/^[a-z0-9-]{1,32}$/)).max(5),
  sort: z.enum(MOD_SORTS),
  offset: z.number().int().min(0).max(10_000),
});
export type ModSearchQuery = z.infer<typeof ModSearchQuery>;

// Installed mods are addressed either by their Modrinth project or, for jars added by hand, by file name.
export const ModKey = z.union([
  z.strictObject({ kind: z.literal('modrinth'), projectId: ModrinthId }),
  z.strictObject({ kind: z.literal('manual'), file: z.string().min(1).max(255).regex(/^[^\\/:*?"<>|\u0000-\u001f]+$/) }),
]);
export type ModKey = z.infer<typeof ModKey>;

/**
 * Argument schemas for every renderer -> main invoke channel. The main process refuses to register a
 * handler that isn't listed here, and every call is parsed against its schema before the handler runs.
 */
export const IpcInvoke = {
  'app:info': none,
  'settings:get': none,
  'settings:set': z.tuple([SettingsPatch]),
  'java:pick': none,
  'java:clear': none,
  'versions:list': none,
  'mods:list': none,
  'servers:ping': z.tuple([ServerAddress]),
  'modrinth:search': z.tuple([ModSearchQuery]),
  'modrinth:categories': none,
  'modrinth:project': z.tuple([ModrinthId]),
  'modrinth:versions': z.tuple([ModrinthId]),
  'mods:state': none,
  'mods:plan': z.tuple([z.strictObject({ projectId: ModrinthId, versionId: ModrinthId.optional() })]),
  'mods:planUpdates': z.tuple([z.array(ModrinthId).max(200)]),
  'mods:apply': z.tuple([z.string().regex(/^[0-9a-f]{16}$/)]),
  'mods:cancel': none,
  'mods:remove': z.tuple([ModKey]),
  'mods:setEnabled': z.tuple([ModKey, z.boolean()]),
  'mods:checkUpdates': none,
  'mods:history': none,
  'mods:undo': z.tuple([z.string().regex(/^[0-9a-f]{16}$/)]),
  'mods:openFolder': none,
  // Stage 6: files come only from native dialogs in the main process; the renderer confirms by review id.
  'mods:pickJar': none,
  'mods:confirmJar': z.tuple([z.string().regex(/^[0-9a-f]{16}$/)]),
  'mods:exportList': none,
  'mods:pickList': none,
  'modpacks:pick': none,
  'modpacks:install': z.tuple([z.string().regex(/^[0-9a-f]{16}$/)]),
  'news:list': none,
  'news:article': z.tuple([NewsId]),

  'profiles:create': z.tuple([NewProfile]),
  'profiles:update': z.tuple([InstallProfileId, ProfilePatch]),
  'profiles:duplicate': z.tuple([InstallProfileId]),
  'profiles:delete': z.tuple([InstallProfileId]),
  'profiles:select': z.tuple([InstallProfileId]),
  'profiles:pickGameDir': z.tuple([InstallProfileId]),
  'profiles:resetGameDir': z.tuple([InstallProfileId]),
  'loaders:availability': z.tuple([GameVersionId]),

  'accounts:list': none,
  'accounts:select': z.tuple([ProfileId]),
  'accounts:remove': z.tuple([ProfileId]),
  'accounts:addOffline': z.tuple([McName]),
  'accounts:avatar': z.tuple([ProfileId]),
  'accounts:signOutMicrosoft': none,
  'auth:microsoft': none,
  'auth:cancel': none,

  'game:launch': z.union([none, z.tuple([z.strictObject({ join: ServerAddress.optional() })])]),
  'game:kill': none,
  'game:cancel': none,
  'folder:open': none,

  'diagnostics:summary': none,
  'diagnostics:analyzeLast': none,
  'diagnostics:checkProfile': none,
  'diagnostics:applyFix': z.tuple([z.string().regex(/^[0-9a-f]{16}$/), z.number().int().min(0).max(50)]),
  'diagnostics:saveReport': z.tuple([z.string().regex(/^[0-9a-f]{16}$/)]),
  'diagnostics:launchHistory': none,
  'diagnostics:openLogs': none,
  'privacy:clearSkinCache': none,
  'privacy:openDataFolder': none,
  'security:status': none,

  'server:info': none,
  'server:start': none,
  'server:stop': none,
  'server:command': z.tuple([z.string().max(256)]),
  'server:syncWhitelist': none,
  'server:openFolder': none,

  // Bedrock: the game itself comes from the Microsoft Store; the launcher opens it, manages its content
  // folders and hosts the official Bedrock Dedicated Server. Import files come only from native dialogs.
  'bedrock:status': none,
  'bedrock:play': none,
  'bedrock:openStore': none,
  'bedrock:content': none,
  'bedrock:openFolder': z.tuple([z.enum(['worlds', 'resource_packs', 'behavior_packs', 'root'])]),
  'bedrock:pickImport': none,
  'bedrock:confirmImport': z.tuple([z.string().regex(/^[0-9a-f]{16}$/), z.number().int().min(0).max(20)]),
  'bedrock:exportWorld': z.tuple([z.string().regex(/^[0-9a-f]{16}$/)]),
  'bedrock:ping': z.tuple([ServerAddress]),
  'bedrock:join': z.tuple([ServerAddress]),
  'bedrock:hostInfo': none,
  'bedrock:hostStart': none,
  'bedrock:hostStop': none,
  'bedrock:hostCommand': z.tuple([z.string().max(256)]),
  'bedrock:hostSyncAllowlist': none,
  'bedrock:hostOpenFolder': none,

  // Signed automatic updates (verified in the main process; the renderer only asks).
  'updates:status': none,
  'updates:check': none,
  'updates:download': none,
  'updates:install': none,
  'updates:openPage': none,
} as const satisfies Record<string, z.ZodType<unknown[]>>;

export type IpcInvokeChannel = keyof typeof IpcInvoke;

// Fire-and-forget renderer -> main messages (no payload).
export const IpcSend = ['window:minimize', 'window:toggleMaximize', 'window:close'] as const;
export type IpcSendChannel = (typeof IpcSend)[number];

// main -> renderer events.
export const IpcEvents = ['window:maximized', 'auth:code', 'game:progress', 'game:log', 'game:state', 'game:exited', 'server:state', 'server:log', 'server:progress', 'settings:changed', 'mods:progress', 'bedrock:hostState', 'bedrock:hostLog', 'bedrock:hostProgress', 'updates:status'] as const;
export type IpcEventChannel = (typeof IpcEvents)[number];
