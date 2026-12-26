// A PATH for a test server on which no real agent CLI is found.
// The server starts the CLIs it finds, under the test HOME: `<cli> --version` at start, and the
// model catalog's list commands 5 s later. cursor-agent writes its config there, also after the
// test removed the folder.
import fs from 'node:fs';
import path from 'node:path';
import { CLIS } from '../src/config.js';

/** The command names of the CLIs the server knows, without the shell of a shell pane and without node (a test fixture CLI). */
export const REAL_CLIS = [...new Set(CLIS.map((c) => c.bin).filter((bin) => bin && bin !== 'bash' && bin !== 'node'))];

const isCommand = (file) => { try { const st = fs.statSync(file); return st.isFile() && (st.mode & 0o111) !== 0; } catch { return false; } };
const link = (target, name) => { try { fs.symlinkSync(target, name); } catch (e) { if (e.code !== 'EEXIST') throw e; } };

/**
 * One folder of symlinks to every command on `basePath` except the agent CLIs
 * and the names in `without`. As on a PATH, the first folder that holds an
 * executable file of a name wins; `node` is this process's own. Returns that
 * folder: it is the whole PATH, so tools that share a folder with a CLI (jq,
 * curl, sleep) stay available. A second call for one `root` adds to the same
 * folder and removes nothing, so call it with the same arguments. A PATH entry
 * that does not exist, or is a file, is skipped, and so is a name that is not
 * an executable file; an empty entry is dropped and a relative one resolved.
 * Any other error (a folder that cannot be
 * listed, a link that cannot be made) is thrown, so a half-built PATH never
 * reaches a suite.
 */
export function cleanCliPath(root, basePath = process.env.PATH || '', without = []) {
  const dir = path.join(root, 'clean-bin');
  fs.mkdirSync(dir, { recursive: true });
  const skip = new Set([...REAL_CLIS, ...without]);
  if (!skip.has('node')) link(process.execPath, path.join(dir, 'node'));
  for (const d of basePath.split(path.delimiter).filter(Boolean)) {
    let names = [];
    try { names = fs.readdirSync(d); } catch (e) { if (e.code === 'ENOENT' || e.code === 'ENOTDIR') continue; throw e; }
    for (const n of names) {
      const file = path.resolve(d, n); // a relative PATH entry would dangle from inside the folder
      if (!skip.has(n) && isCommand(file)) link(file, path.join(dir, n));
    }
  }
  return dir;
}
