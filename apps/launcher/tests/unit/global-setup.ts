import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

// Every test run gets one temp folder (os.tmpdir() points into it for all test files) and removes it at
// the end, so temp game folders, archives and staging areas never pile up in the user's %TEMP%.
export default async function setup() {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'sleepynes-test-run-'));
  process.env.TEMP = process.env.TMP = process.env.TMPDIR = root;
  return async () => {
    await fsp.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  };
}
