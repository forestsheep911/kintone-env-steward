import { spawnSync } from 'node:child_process';

export function ghApiJson(path, { paginate = false } = {}) {
  const args = paginate
    ? ['api', '--paginate', path]
    : ['api', path];
  const result = spawnSync('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) {
    throw new Error(`gh api failed (${path}): ${(result.stderr || result.stdout || '').trim()}`);
  }
  const text = result.stdout.trim();
  if (!text) return paginate ? [] : null;
  if (paginate) {
    return text
      .split(/\r?\n/)
      .filter(Boolean)
      .flatMap((line) => JSON.parse(line));
  }
  return JSON.parse(text);
}

export function fetchOrgRepos(org) {
  return ghApiJson(`orgs/${org}/repos?per_page=100&type=all`, { paginate: true });
}

export function fetchRepoReadme(org, name) {
  try {
    const data = ghApiJson(`repos/${org}/${name}/readme`);
    if (!data?.content) return '';
    return Buffer.from(data.content, 'base64').toString('utf8');
  } catch {
    return '';
  }
}