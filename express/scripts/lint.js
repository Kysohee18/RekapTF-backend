import { readdirSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

function files(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : path.endsWith('.js') ? [path] : [];
  });
}
for (const file of ['src', 'scripts', 'test'].flatMap(files)) execFileSync(process.execPath, ['--check', file], { stdio: 'inherit' });
console.log('lint OK');
