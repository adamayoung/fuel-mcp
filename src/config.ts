import { z } from 'zod';
import { KNOWN_FUELS, resolveFuel } from './fuel/fuelTypes.js';
import type { StorageSettings } from './storage/azure.js';
import { formatIssues, StorageEnv, storageSettings, unresolvedKeyVault } from './storage/config.js';

const csv = z
  .string()
  .optional()
  .transform((value) =>
    (value ?? '')
      .split(',')
      .map((item) => item.trim())
      .filter((item) => item.length > 0),
  );

const EnvSchema = z.object({
  HOST: z.string().min(1).default('0.0.0.0'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error', 'silent']).default('info'),
  ALLOWED_HOSTS: csv,
  AUTH_FAILURE_LIMIT: z.coerce.number().int().min(1).default(10),
  AUTH_FAILURE_WINDOW_SECONDS: z.coerce.number().int().min(1).default(900),
  // Per-account tool call limits: a safety net against a runaway agent.
  READ_CALLS_PER_MINUTE: z.coerce.number().int().min(1).default(60),
  READ_CALLS_PER_HOUR: z.coerce.number().int().min(1).default(600),
  // Express `trust proxy`: 'loopback' (a proxy on this machine) or a hop count (e.g. 1 behind
  // Azure App Service's front end). Decides whether X-Forwarded-For sets the client IP.
  TRUST_PROXY: z
    .union([z.literal('loopback'), z.coerce.number().int().min(0).max(10)])
    .default('loopback'),
  PUBLIC_URL: z.url({ protocol: /^https?$/ }),
  OAUTH_TOKEN_KEY: z.string().trim(),
  OAUTH_ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().min(60).max(86_400).default(3600),
  OAUTH_REFRESH_TOKEN_TTL_SECONDS: z.coerce
    .number()
    .int()
    .min(3600)
    .max(30 * 86_400)
    .default(30 * 86_400),
  OAUTH_REDIRECT_URIS: csv,
  // SECRET (Key Vault in prod): what the sign-in page asks for.
  SIGN_IN_PASSPHRASE: z.string().min(12, 'at least 12 characters').max(1024),
  // Fuel when a tool call doesn't name one: a code (E10) or a name (petrol, diesel).
  DEFAULT_FUEL: z.string().trim().min(1).default('E10'),
  // Where "near me" is when a call gives no location: a postcode, outcode, place or "lat,lon".
  // Personal data: set it in the app settings, never in the repo.
  HOME_LOCATION: z.string().trim().max(100).optional(),
  // Local runs without Azure: read the snapshot from this file instead of Blob storage.
  SNAPSHOT_FILE: z.string().trim().min(1).optional(),
  ...StorageEnv.partial({ STORAGE_ACCOUNT: true }).shape,
});

/** Where Claude's hosted apps (claude.ai, Desktop, mobile, Cowork) send the OAuth response. */
export const CLAUDE_REDIRECT_URI = 'https://claude.ai/api/mcp/auth_callback';
/**
 * ChatGPT's stable callback (OpenAI's auth docs), used because we send RFC 9207 `iss`. Built in
 * because this server is read-only and holds no personal data: a code sent here only ever
 * reaches ChatGPT, and sign-in still needs the passphrase.
 * Muse's callback is community-reported, not published by Meta, so it stays in
 * OAUTH_REDIRECT_URIS.
 */
export const CHATGPT_REDIRECT_URI = 'https://chatgpt.com/connector_platform_oauth_redirect';

export interface OAuthConfig {
  /** Public origin of this server, e.g. https://mcp.example.com. Also the OAuth issuer. */
  readonly publicUrl: URL;
  /** 32-byte AES-256-GCM key that seals OAuth tokens. */
  readonly tokenKey: Buffer;
  readonly accessTokenTtlSeconds: number;
  readonly refreshTokenTtlSeconds: number;
  /** Exact non-loopback redirect URIs clients may register. Loopback (Claude Code) is always ok. */
  readonly redirectUris: readonly string[];
}

export interface Config {
  readonly host: string;
  readonly port: number;
  readonly logLevel: 'debug' | 'info' | 'warn' | 'error' | 'silent';
  /** Host header values accepted on /mcp. Empty disables DNS rebinding protection. */
  readonly allowedHosts: readonly string[];
  readonly authFailureLimit: number;
  readonly authFailureWindowMs: number;
  /** Per-account tool call limits. */
  readonly callLimits: { readonly perMinute: number; readonly perHour: number };
  /** Express `trust proxy` setting: 'loopback' or the number of trusted proxy hops. */
  readonly trustProxy: 'loopback' | number;
  readonly oauth: OAuthConfig;
  /** SIGN_IN_PASSPHRASE. Secret: never log it. */
  readonly passphrase: string;
  /** Fuel code used when a call names none. */
  readonly defaultFuel: string;
  /** HOME_LOCATION: personal, never logged. */
  readonly homeLocation?: string;
  /** Where the snapshot and history live, or a local file for development. */
  readonly data: { readonly storage: StorageSettings } | { readonly snapshotFile: string };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  // Treat empty strings as unset so `PORT=` in a .env file falls back to the default.
  const cleaned = Object.fromEntries(Object.entries(env).filter(([, value]) => value !== ''));
  const parsed = EnvSchema.safeParse(cleaned);
  if (!parsed.success) {
    throw new Error(`Invalid configuration: ${formatIssues(parsed.error)}`);
  }
  const e = parsed.data;
  return {
    host: e.HOST,
    port: e.PORT,
    logLevel: e.LOG_LEVEL,
    allowedHosts: e.ALLOWED_HOSTS,
    authFailureLimit: e.AUTH_FAILURE_LIMIT,
    authFailureWindowMs: e.AUTH_FAILURE_WINDOW_SECONDS * 1000,
    callLimits: { perMinute: e.READ_CALLS_PER_MINUTE, perHour: e.READ_CALLS_PER_HOUR },
    trustProxy: e.TRUST_PROXY,
    oauth: oauthConfig(e),
    passphrase: passphrase(e.SIGN_IN_PASSPHRASE),
    defaultFuel: defaultFuel(e.DEFAULT_FUEL),
    homeLocation: e.HOME_LOCATION,
    data: dataSource(e),
  };
}

function passphrase(value: string): string {
  unresolvedKeyVault('SIGN_IN_PASSPHRASE', value);
  return value;
}

function defaultFuel(value: string): string {
  const code = resolveFuel(value);
  if (code === undefined) {
    throw new Error(`Invalid configuration: DEFAULT_FUEL must be one of ${KNOWN_FUELS.join(', ')}`);
  }
  return code;
}

function dataSource(e: z.infer<typeof EnvSchema>): Config['data'] {
  if (e.SNAPSHOT_FILE !== undefined) return { snapshotFile: e.SNAPSHOT_FILE };
  if (e.STORAGE_ACCOUNT === undefined) {
    throw new Error('Invalid configuration: set STORAGE_ACCOUNT (or SNAPSHOT_FILE for local runs)');
  }
  return { storage: storageSettings({ ...e, STORAGE_ACCOUNT: e.STORAGE_ACCOUNT }) };
}

function oauthConfig(e: z.infer<typeof EnvSchema>): OAuthConfig {
  const publicUrl = new URL(e.PUBLIC_URL);
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(publicUrl.hostname);
  if (publicUrl.protocol !== 'https:' && !loopback) {
    throw new Error('Invalid configuration: PUBLIC_URL must be https (except on localhost)');
  }
  if (publicUrl.pathname !== '/' || publicUrl.search !== '' || publicUrl.hash !== '') {
    throw new Error('Invalid configuration: PUBLIC_URL must be an origin, e.g. https://host');
  }

  unresolvedKeyVault('OAUTH_TOKEN_KEY', e.OAUTH_TOKEN_KEY);
  const tokenKey = Buffer.from(e.OAUTH_TOKEN_KEY, 'base64');
  if (tokenKey.length !== 32 || !/^[A-Za-z0-9+/]+={0,2}$/.test(e.OAUTH_TOKEN_KEY)) {
    throw new Error(
      'Invalid configuration: OAUTH_TOKEN_KEY must be 32 random bytes, base64 encoded ' +
        '(openssl rand -base64 32)',
    );
  }

  for (const uri of e.OAUTH_REDIRECT_URIS) {
    if (!URL.canParse(uri) || new URL(uri).protocol !== 'https:') {
      throw new Error('Invalid configuration: OAUTH_REDIRECT_URIS must be https URLs');
    }
  }

  return {
    publicUrl,
    tokenKey,
    accessTokenTtlSeconds: e.OAUTH_ACCESS_TOKEN_TTL_SECONDS,
    refreshTokenTtlSeconds: e.OAUTH_REFRESH_TOKEN_TTL_SECONDS,
    redirectUris: [CLAUDE_REDIRECT_URI, CHATGPT_REDIRECT_URI, ...e.OAUTH_REDIRECT_URIS],
  };
}
