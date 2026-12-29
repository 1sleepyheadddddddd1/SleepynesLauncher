import os from 'node:os';
import type { Rule } from './types';

export const OS_NAME = ({ win32: 'windows', darwin: 'osx', linux: 'linux' } as Record<string, string>)[process.platform] ?? process.platform;
const ARCH = process.arch === 'ia32' ? 'x86' : process.arch;

function ruleMatches(rule: Rule, features: Record<string, boolean>): boolean {
  if (rule.os) {
    if (rule.os.name && rule.os.name !== OS_NAME) return false;
    if (rule.os.arch && rule.os.arch !== ARCH) return false;
    if (rule.os.version && !new RegExp(rule.os.version).test(os.release())) return false;
  }
  for (const [key, value] of Object.entries(rule.features ?? {})) {
    if (Boolean(features[key]) !== value) return false;
  }
  return true;
}

// Mojang rule semantics: no rules = allowed; otherwise start disallowed and the LAST matching rule wins.
export function isAllowed(rules: Rule[] | undefined, features: Record<string, boolean> = {}): boolean {
  if (!rules?.length) return true;
  let allowed = false;
  for (const rule of rules) {
    if (ruleMatches(rule, features)) allowed = rule.action === 'allow';
  }
  return allowed;
}
