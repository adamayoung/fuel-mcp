import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';

const BASE = {
  PUBLIC_URL: 'https://mcp.example.com',
  OAUTH_TOKEN_KEY: randomBytes(32).toString('base64'),
  SIGN_IN_PASSPHRASE: 'a long enough passphrase',
  STORAGE_ACCOUNT: 'stmcpshared',
};

describe('loadConfig', () => {
  it('loads defaults: E10, the fuel tables and container', () => {
    const config = loadConfig(BASE);
    expect(config.defaultFuel).toBe('E10');
    expect(config.data).toEqual({
      storage: {
        accountName: 'stmcpshared',
        container: 'fuel',
        priceChangesTable: 'fuelPriceChanges',
        dailyStatsTable: 'fuelDailyStats',
        managedIdentityClientId: undefined,
      },
    });
  });

  it('takes a fuel name as the default fuel', () => {
    expect(loadConfig({ ...BASE, DEFAULT_FUEL: 'diesel' }).defaultFuel).toBe('B7_STANDARD');
    expect(() => loadConfig({ ...BASE, DEFAULT_FUEL: 'lpg' })).toThrow(/DEFAULT_FUEL/);
  });

  it('refuses short or unresolved passphrases without echoing them', () => {
    expect(() => loadConfig({ ...BASE, SIGN_IN_PASSPHRASE: 'short' })).toThrow(
      /SIGN_IN_PASSPHRASE/,
    );
    const ref = '@Microsoft.KeyVault(VaultName=kv;SecretName=sign-in-passphrase)';
    expect(() => loadConfig({ ...BASE, SIGN_IN_PASSPHRASE: ref })).toThrow(/Key Vault/);
    try {
      loadConfig({ ...BASE, SIGN_IN_PASSPHRASE: 'short' });
    } catch (error) {
      expect(String(error)).not.toContain('short"');
    }
  });

  it('needs storage or a snapshot file', () => {
    const rest: Record<string, string> = { ...BASE };
    delete rest.STORAGE_ACCOUNT;
    expect(() => loadConfig(rest)).toThrow(/STORAGE_ACCOUNT/);
    expect(loadConfig({ ...rest, SNAPSHOT_FILE: 'snap.json.gz' }).data).toEqual({
      snapshotFile: 'snap.json.gz',
    });
    expect(() => loadConfig({ ...BASE, STORAGE_ACCOUNT: 'Bad_Name' })).toThrow(/STORAGE_ACCOUNT/);
  });
});
