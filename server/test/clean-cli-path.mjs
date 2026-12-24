// A PATH for a test server on which no real agent CLI is found.
// The server starts the CLIs it finds, under the test HOME: `<cli> --version` at start, and the
// model catalog's list commands 5 s later. cursor-agent writes its config there, also after the
// test removed the folder.
import fs from 'node:fs';
import path from 'node:path';
import { CLIS } from '../src/config.js';

/** The command names of every CLI the server knows, without the shell of a shell pane. */
export const REAL_CLIS = [...new Set(CLIS.map((c) => c.bin).filter((bin) => bin && bin !== 'bash'))];

/**
 * One folder of symlinks to every command on `basePath` except the agent CLIs
 * and the names in `without`; the first folder of `basePath` wins, as on a PATH.
 * Returns that folder: it is the whole PATH, so tools that share a folder with a
 * CLI (jq, curl, sleep, node) stay available.
 */
export function cleanCliPath(root, basePath = process.env.PATH || '', without = []) {
  const dir = path.join(root, 'clean-bin');
  if (fs.existsSync(dir)) return dir;
  fs.mkdirSync(dir, { recursive: true });
  const skip = new Set([...REAL_CLIS, ...without]);
  for (const d of basePath.split(path.delimiter).filter(Boolean)) {
    let names = [];
    try { names = fs.readdirSync(d); } catch { continue; }
    for (const n of names) {
      if (skip.has(n)) continue;
      try { fs.symlinkSync(path.join(d, n), path.join(dir, n)); } catch { /* the first folder wins */ }
    }
  }
  return dir;
}
