import { z } from 'zod';
import type { StorageSettings } from './azure.js';

// Azure naming rules: account 3-24 lower-case letters and digits; container 3-63; table 3-63
// letters and digits starting with a letter.
export const StorageEnv = z.object({
  STORAGE_ACCOUNT: z.string().regex(/^[a-z0-9]{3,24}$/, 'a storage account name'),
  STORAGE_CONTAINER: z
    .string()
    .regex(/^[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])$/)
    .default('fuel'),
  PRICE_CHANGES_TABLE: z
    .string()
    .regex(/^[A-Za-z][A-Za-z0-9]{2,62}$/)
    .default('fuelPriceChanges'),
  DAILY_STATS_TABLE: z
    .string()
    .regex(/^[A-Za-z][A-Za-z0-9]{2,62}$/)
    .default('fuelDailyStats'),
  // App Service sets this for a user-assigned identity only when we do; the Bicep does.
  AZURE_CLIENT_ID: z.string().uuid().optional(),
});

export function storageSettings(e: z.infer<typeof StorageEnv>): StorageSettings {
  return {
    accountName: e.STORAGE_ACCOUNT,
    container: e.STORAGE_CONTAINER,
    priceChangesTable: e.PRICE_CHANGES_TABLE,
    dailyStatsTable: e.DAILY_STATS_TABLE,
    managedIdentityClientId: e.AZURE_CLIENT_ID,
  };
}

/** Treat empty strings as unset so `X=` in a .env file falls back to the default. */
export function cleanEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  return Object.fromEntries(
    Object.entries(env).filter(
      (entry): entry is [string, string] => entry[1] !== '' && entry[1] !== undefined,
    ),
  );
}

export function unresolvedKeyVault(name: string, value: string): void {
  if (value.startsWith('@Microsoft.KeyVault(')) {
    throw new Error(
      `Invalid configuration: ${name} is an unresolved Key Vault reference. Check the app's ` +
        'identity has Key Vault Secrets User on the vault',
    );
  }
}

export function formatIssues(error: z.ZodError): string {
  // Name the setting, never echo its value: some are secrets.
  return error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ');
}
