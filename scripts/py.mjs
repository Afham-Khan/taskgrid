// Runs the api/.venv Python with the given arguments from inside api/.
// `node scripts/py.mjs --setup` creates the venv and installs requirements.txt.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const api = resolve(import.meta.dirname, '..', 'api');
const venvPython = process.platform === 'win32'
  ? resolve(api, '.venv', 'Scripts', 'python.exe')
  : resolve(api, '.venv', 'bin', 'python');

const run = (cmd, args) => {
  const { status } = spawnSync(cmd, args, { cwd: api, stdio: 'inherit' });
  if (status !== 0) process.exit(status ?? 1);
};

const args = process.argv.slice(2);

if (args[0] === '--setup') {
  if (!existsSync(venvPython)) run(process.platform === 'win32' ? 'python' : 'python3', ['-m', 'venv', '.venv']);
  run(venvPython, ['-m', 'pip', 'install', '--upgrade', 'pip', '--quiet']);
  run(venvPython, ['-m', 'pip', 'install', '-r', 'requirements.txt']);
  process.exit(0);
}

if (!existsSync(venvPython)) {
  console.error('api/.venv is missing. Run `npm run setup:api` first.');
  process.exit(1);
}
run(venvPython, args);
