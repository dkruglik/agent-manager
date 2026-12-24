// A PATH for a test server on which no real agent CLI is found.
// At start the server runs `<cli> --version` for each CLI on its PATH, under the test HOME;
// cursor-agent writes its config there, also after the test removed the folder.
import fs from 'node:fs';
import path from 'node:path';

export const REAL_CLIS = ['claude', 'cursor-agent', 'vibe', 'codex', 'opencode', 'agy', 'pi', 'hermes'];

/**
 * `basePath` without the folders that hold a real CLI. node can share a folder
 * with them, so it is linked into `<root>/node-bin`, which comes first.
 */
export function cleanCliPath(root, basePath = process.env.PATH || '') {
  const dir = path.join(root, 'node-bin');
  fs.mkdirSync(dir, { recursive: true });
  if (!fs.existsSync(path.join(dir, 'node'))) fs.symlinkSync(process.execPath, path.join(dir, 'node'));
  const kept = basePath.split(path.delimiter)
    .filter((d) => d && !REAL_CLIS.some((cli) => fs.existsSync(path.join(d, cli))));
  return [dir, ...kept].join(path.delimiter);
}
