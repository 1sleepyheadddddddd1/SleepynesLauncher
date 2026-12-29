// Real end-to-end check, run inside Electron's main process (npm run test:launch):
//   1. installs + launches Fabric with the mod pack and an offline account, until the game renders;
//   2. prepares an offline-mode server (EULA intentionally not accepted) and starts it;
//   3. launches the client with a join address and waits for it to connect.
// Downloads ~1 GB on first run. Set SLEEPYNES_E2E_DATA to a cache folder; SLEEPYNES_E2E_VERSION overrides 1.21.1.
import fs from 'node:fs';
import path from 'node:path';
import { app } from 'electron';
import { DEFAULT_SETTINGS, type InstallProfile, type Settings } from '@sleepynes/shared';
import { launchGame, type LaunchSession } from '../../src/main/game/launch';
import { prepareServer, startServer } from '../../src/main/server/host';
import { dashed, offlineUuid } from '../../src/main/game/identity';
import { paths } from '../../src/main/paths';
import yazl from 'yazl';
import { analyzeLastCrash, applyFix, captureLine, finishCapture, setRecordsDirFor, startCapture } from '../../src/main/diagnostics';

const dataDir = process.env.SLEEPYNES_E2E_DATA;
if (!dataDir) {
  console.error('Set SLEEPYNES_E2E_DATA to a cache folder');
  process.exit(2);
}
app.setPath('userData', dataDir);
const gameVersion = process.env.SLEEPYNES_E2E_VERSION ?? '1.21.1';
const logFile = path.join(dataDir, 'e2e.log');
fs.mkdirSync(dataDir, { recursive: true });
fs.writeFileSync(logFile, '');
const log = (line: string) => {
  fs.appendFileSync(logFile, `${line}\n`);
  process.stdout.write(`${line}\n`);
};

// SLEEPYNES_E2E_SCENARIO: "full" (default: launch + server + join), "launch" (one launch with
// SLEEPYNES_E2E_LOADER = vanilla|fabric|forge|neoforge), or "cancel" (abort a fresh install mid-download).
const scenario = process.env.SLEEPYNES_E2E_SCENARIO ?? 'full';
const loader = (process.env.SLEEPYNES_E2E_LOADER ?? 'fabric') as InstallProfile['loader'];
const settings: Settings = { ...DEFAULT_SETTINGS, memoryMb: 3072, width: 854, height: 480 };
const profile: InstallProfile = { ...DEFAULT_SETTINGS.profiles[0]!, gameVersion, loader, folder: `e2e-${loader}-${gameVersion}` };
const session = (name: string): LaunchSession => ({ name, uuid: offlineUuid(name), accessToken: '0', xuid: '0', userType: 'legacy' });

function runUntil(label: string, start: (onLog: (l: string) => void) => Promise<import('node:child_process').ChildProcess>, done: RegExp, timeoutMs: number) {
  return new Promise<void>((resolve, reject) => {
    let finished = false;
    let child: import('node:child_process').ChildProcess | undefined;
    const finish = (err?: Error) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      child?.kill();
      if (err) reject(err);
      else resolve();
    };
    const timer = setTimeout(() => finish(new Error(`${label}: timed out`)), timeoutMs);
    let stage = '';
    start((line) => {
      if (line.includes('<log4j:')) return finish(new Error(`${label}: raw log4j XML reached the console: ${line}`));
      if (/Setting user: (?!E2E|\$\{)/.test(line)) return finish(new Error(`${label}: Log4j expanded a lookup (Log4Shell is open): ${line}`));
      if (/Setting user:/.test(line)) log(`  ${label} | ${line}`);
      if (/^\[(launcher|mods)\]|Connecting to|Loading \d+ mods|EULA|Sound engine/.test(line)) log(`  ${label} | ${line}`);
      if (done.test(line)) {
        log(`PASS ${label}`);
        finish();
      }
    })
      .then((c) => {
        child = c;
        log(`  ${label} | log4j arguments: ${c.spawnargs.filter((a) => /log4j/i.test(a) && a.startsWith('-Dlog4j')).join(' ') || 'none'}`);
        c.on('exit', (code) => finish(new Error(`${label}: process exited (${code}) before success`)));
        void stage;
      })
      .catch((err: Error) => finish(err));
    stage = 'started';
  });
}

void app.whenReady().then(async () => {
  const t0 = Date.now();
  try {
    let lastStage = '';
    const onProgress = (p: { stage: string }) => {
      if (p.stage !== lastStage) log(`  progress: ${(lastStage = p.stage)} (${Math.round((Date.now() - t0) / 1000)}s)`);
    };

    if (scenario === 'crash') {
      // A real crash: a Fabric mod that requires a mod which doesn't exist.
      setRecordsDirFor(path.join(dataDir, 'diagnostics'));
      const crashProfile: InstallProfile = { ...profile, folder: 'e2e-crash' };
      const modsDir = path.join(paths.profileDir(crashProfile), 'mods');
      fs.mkdirSync(modsDir, { recursive: true });
      for (const f of fs.readdirSync(modsDir)) if (f.startsWith('broken-')) fs.rmSync(path.join(modsDir, f));
      const zip = new yazl.ZipFile();
      zip.addBuffer(Buffer.from(JSON.stringify({ schemaVersion: 1, id: 'broken_mod', name: 'Broken Mod', version: '1.0.0', depends: { sleepynes_missing_dep: '*' } })), 'fabric.mod.json');
      zip.end();
      const chunks: Buffer[] = [];
      for await (const c of zip.outputStream) chunks.push(c as Buffer);
      fs.writeFileSync(path.join(modsDir, 'broken-mod-1.0.jar'), Buffer.concat(chunks));

      // Fabric reports the problem, then shows its error window; the test closes the process like a user would.
      await startCapture(settings, crashProfile);
      const child = await launchGame({ settings, profile: crashProfile, session: session('E2EPlayer'), onProgress, onLog: (l) => captureLine(l) });
      const code = await new Promise<number | null>((resolve) => {
        const timer = setTimeout(() => child.kill(), 240_000);
        let seen = false;
        child.stdout?.on('data', (d: Buffer) => {
          if (!seen && /which is missing|Incompatible mods found/i.test(d.toString())) {
            seen = true;
            setTimeout(() => child.kill(), 1500);
          }
        });
        child.on('exit', (c) => (clearTimeout(timer), resolve(c)));
      });
      const outcome = await finishCapture({ exitCode: code });
      log(`  crash run ended: exit ${code}, outcome ${outcome}`);
      const diagnosis = await analyzeLastCrash({ appVersion: '0.0.0-e2e', player: 'E2EPlayer' });
      if (!diagnosis) throw new Error('no diagnosis');
      for (const f of diagnosis.findings) log(`  finding: [${f.category}] ${f.title} | fixes: ${f.actions.map((a) => a.label).join(' ; ')}`);
      const missing = diagnosis.findings.find((f) => f.category === 'missing-dependency' && /sleepynes_missing_dep/.test(f.title));
      if (!missing) throw new Error(`missing-dependency not diagnosed; evidence lines: ${diagnosis.report.split('\n').filter((l) => /missing|incompatible/i.test(l)).slice(0, 5).join(' | ')}`);
      log('PASS real crash diagnosed as a missing dependency');
      if (/E2EPlayer/.test(diagnosis.report) || diagnosis.report.includes(process.env.USERPROFILE ?? '#never#')) throw new Error('report is not redacted');
      log('PASS report redacts the player name and home folder');

      const disable = missing.actions.find((a) => a.kind === 'disable-mod');
      if (!disable) throw new Error('no disable fix offered');
      await applyFix(diagnosis.id, disable.index, { profile: crashProfile, setProfileMemory: () => {}, useAutoJava: () => {} });
      if (!fs.existsSync(path.join(modsDir, 'broken-mod-1.0.jar.disabled'))) throw new Error('fix did not disable the jar');
      log(`PASS applied fix: ${disable.label}`);

      await runUntil('relaunch after fix', (onLog) => launchGame({ settings, profile: crashProfile, session: session('E2EPlayer'), onProgress, onLog }), /Sound engine started/, 300_000);
      log(`ALL PASSED in ${Math.round((Date.now() - t0) / 1000)}s`);
      return app.exit(0);
    }

    if (scenario === 'cancel') {
      const abort = new AbortController();
      setTimeout(() => abort.abort(new Error('Launch cancelled')), 4000);
      const outcome = await launchGame({ settings, profile, session: session('E2EPlayer'), onProgress, onLog: () => {}, signal: abort.signal }).then(
        (child) => {
          child.kill();
          return 'launched';
        },
        (err: Error) => err.message,
      );
      if (!/cancel/i.test(outcome)) throw new Error(`expected a cancellation, got: ${outcome}`);
      const leftovers: string[] = [];
      const walk = (dir: string) => {
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
          const p = path.join(dir, e.name);
          if (e.isDirectory()) walk(p);
          else if (e.name.endsWith('.part')) leftovers.push(p);
        }
      };
      walk(path.join(dataDir, 'minecraft'));
      if (leftovers.length) throw new Error(`partial downloads left behind: ${leftovers.slice(0, 3).join(', ')}`);
      log(`PASS cancel mid-install (${outcome}); no partial files left`);
      log(`ALL PASSED in ${Math.round((Date.now() - t0) / 1000)}s`);
      return app.exit(0);
    }

    let readyFired = false;
    await runUntil(
      `${loader} launch`,
      // The name is a harmless Log4j lookup: a vulnerable game logs "Setting user: 1.8.0_51" instead of the name.
      (onLog) => launchGame({ settings, profile, session: session('${sys:java.version}'), onProgress, onLog, onReady: () => (readyFired = true) }),
      /Sound engine started/,
      600_000,
    );
    await new Promise((r) => setTimeout(r, 300));
    if (!readyFired) throw new Error('onReady was not called when the game reported ready');
    log('PASS game-ready detection');
    if (scenario === 'launch') {
      log(`ALL PASSED in ${Math.round((Date.now() - t0) / 1000)}s`);
      return app.exit(0);
    }

    // Seed ops.json as an older build left it (host auto-opped) plus an op the host added by hand.
    const serverDir = paths.serverDir(gameVersion);
    fs.mkdirSync(serverDir, { recursive: true });
    const handOp = { uuid: dashed(offlineUuid('HandOp')), name: 'HandOp', level: 2, bypassesPlayerLimit: false };
    fs.writeFileSync(path.join(serverDir, 'ops.json'), JSON.stringify([{ uuid: dashed(offlineUuid('E2EHost')), name: 'E2EHost', level: 4, bypassesPlayerLimit: true }, handOp]));

    const prepared = await prepareServer({ gameVersion, port: 25599, motd: 'E2E', host: 'E2EHost', friends: ['E2EFriend'], eulaAccepted: false, grantHostOp: false, onlineMode: false, onProgress });
    const props = fs.readFileSync(path.join(prepared.dir, 'server.properties'), 'utf8');
    if (!/online-mode=false/.test(props) || !/white-list=true/.test(props)) throw new Error('server.properties not configured');
    log('PASS server config (online-mode=false, whitelist on)');
    const ops = JSON.parse(fs.readFileSync(path.join(prepared.dir, 'ops.json'), 'utf8')) as { name: string }[];
    if (ops.some((o) => o.name === 'E2EHost') || !ops.some((o) => o.name === 'HandOp')) throw new Error(`unexpected ops.json: ${JSON.stringify(ops)}`);
    log('PASS host not auto-opped; hand-added op kept');
    await new Promise<void>((resolve, reject) => {
      const proc = startServer({ ...prepared, memoryMb: 1024, onLog: (l) => /agree to the EULA/.test(l) && log('PASS server reaches EULA check') });
      log(`  server arguments: ${proc.spawnargs.slice(1).join(' ')}`);
      proc.on('exit', () => resolve());
      proc.on('error', reject);
    });

    await runUntil('direct join', (onLog) => launchGame({ settings, profile, session: session('E2EFriend'), onProgress, onLog, joinAddress: '127.0.0.1:25599' }), /Connecting to 127\.0\.0\.1, 25599/, 240_000);

    log(`ALL PASSED in ${Math.round((Date.now() - t0) / 1000)}s`);
    app.exit(0);
  } catch (err) {
    log(`FAILED: ${(err as Error).stack ?? String(err)}`);
    app.exit(1);
  }
});
