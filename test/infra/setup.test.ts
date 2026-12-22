import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const NAME = 'fuel-mcp-github-deploy';

// Stands in for the Azure CLI: logs each call, answers `ad app list` with $APP_IDS, and fails at
// `ad sp create`, which ends the script once it has chosen an app.
const FAKE_AZ = `#!/usr/bin/env bash
echo "$*" >>"$CALLS"
case "$*" in
  "ad app list"*) [[ -z "$APP_IDS" ]] || printf '%s\\n' "$APP_IDS" ;;
  "ad app create"*) echo created-app ;;
  "ad sp "*) exit 1 ;;
  *) echo stub ;;
esac
`;

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'fuel-setup-'));
  for (const [name, body] of [
    ['az', FAKE_AZ],
    ['gh', '#!/usr/bin/env bash\n'],
  ] as const) {
    writeFileSync(join(dir, name), body);
    chmodSync(join(dir, name), 0o755);
  }
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function runSetup(appIds: string[]) {
  const calls = join(dir, 'calls');
  const { status, stderr } = spawnSync('bash', ['infra/setup.sh'], {
    encoding: 'utf8',
    env: {
      PATH: `${dir}:${process.env.PATH ?? ''}`,
      CALLS: calls,
      APP_IDS: appIds.join('\n'),
      PLAN_ID: 'plan',
      REPO: 'owner/repo',
    },
  });
  return { status, stderr, calls: readFileSync(calls, 'utf8') };
}

describe('setup.sh app registration', () => {
  it('uses the app with exactly this name', () => {
    const { calls } = runSetup(['app-1']);
    // `--display-name` alone matches every app whose name starts with it.
    expect(calls).toContain(`--query [?displayName=='${NAME}'].appId`);
    expect(calls).toContain('ad sp create --id app-1');
    expect(calls).not.toContain('ad app create');
  });

  it('creates the app when none has this name', () => {
    expect(runSetup([]).calls).toContain('ad sp create --id created-app');
  });

  it('stops when two apps have this name', () => {
    const { status, stderr, calls } = runSetup(['app-1', 'app-2']);
    expect(status).toBe(1);
    expect(stderr).toContain('more than one app registration');
    expect(calls).not.toMatch(/ad (sp|app create|app federated-credential)/);
  });
});
