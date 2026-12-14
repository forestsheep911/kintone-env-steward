import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { requireBusiness } from './pure.mjs';

export async function acquireProcessLock(path) {
  const child = spawn('/usr/bin/python3', [fileURLToPath(new URL('./process-lock.py', import.meta.url)), path], { stdio: ['pipe', 'pipe', 'ignore'] });
  child.stdin.on('error', () => {});
  let ready = false, ended = false;
  const exited = new Promise((resolve) => { child.once('exit', (code) => { ended = true; resolve(code); }); child.once('error', () => { ended = true; resolve(74); }); });
  const acquired = new Promise((resolve) => {
    let output = '';
    child.stdout.on('data', (bytes) => { output += bytes; if (output === 'locked\n') { ready = true; resolve(true); } else if (output.length > 64) resolve(false); });
  });
  const timeout = setTimeout(() => child.kill('SIGKILL'), 5000);
  const result = await Promise.race([acquired, exited.then(() => false)]);
  clearTimeout(timeout);
  if (!result) { child.stdin.end(); await exited; requireBusiness(false, child.exitCode === 73 ? 'scope-already-claimed' : 'process-lock-unavailable'); }
  return {
    assertHeld() { requireBusiness(ready && !ended && child.exitCode === null && child.signalCode === null && child.stdin.writable, 'process-lock-lost'); },
    async release() { child.stdin.end(); await exited; },
  };
}
