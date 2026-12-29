// Shapes of Mojang / Fabric version metadata (only the fields the launcher uses).

export interface Rule {
  action: 'allow' | 'disallow';
  os?: { name?: string; arch?: string; version?: string };
  features?: Record<string, boolean>;
}

export interface Artifact {
  path: string;
  url: string;
  sha1?: string;
  size?: number;
}

export interface Library {
  name: string;
  url?: string; // maven repository base (Fabric-style entries)
  sha1?: string;
  size?: number;
  rules?: Rule[];
  natives?: Record<string, string>;
  extract?: { exclude?: string[] };
  downloads?: { artifact?: Artifact; classifiers?: Record<string, Artifact> };
}

export type Argument = string | { rules?: Rule[]; value: string | string[] };

export interface Download {
  url: string;
  sha1: string;
  size: number;
}

export interface VersionJson {
  id: string;
  /** Vanilla version whose client jar this profile runs (set by the launcher). */
  jarId: string;
  /**
   * Forge/NeoForge expect the client jar at versions/<id>/<id>.jar (their arguments reference
   * ${version_name}.jar), like the official launcher lays it out. Set for those loaders.
   */
  copyJar?: boolean;
  type?: string;
  mainClass: string;
  libraries: Library[];
  arguments?: { game?: Argument[]; jvm?: Argument[] };
  minecraftArguments?: string;
  assetIndex: { id: string; url: string; sha1: string; size: number };
  downloads?: { client?: Download; server?: Download };
  javaVersion?: { component: string; majorVersion: number };
  /** Mojang's log config for this version; on 1.7 – 1.18.1 it is what closes Log4Shell. */
  logging?: { client?: { argument: string; file: Download & { id: string }; type?: string } };
}

export type { Progress } from '@sleepynes/shared';
export type ProgressFn = (p: import('@sleepynes/shared').Progress) => void;
export type LogFn = (line: string) => void;
