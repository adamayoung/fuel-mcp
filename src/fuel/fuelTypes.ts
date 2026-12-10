/**
 * Fuel Finder's fuel grade codes. The regulations don't fix the list ("grades of motor fuel
 * usually offered for sale"), so an unknown code is passed through, never dropped.
 */
export const FUEL_TYPES = {
  E10: { label: 'Unleaded petrol (E10)', aliases: ['unleaded', 'petrol', 'e10', 'regular'] },
  E5: {
    label: 'Super unleaded petrol (E5)',
    aliases: ['super', 'super unleaded', 'premium unleaded', 'premium petrol', 'e5'],
  },
  B7_STANDARD: { label: 'Diesel (B7)', aliases: ['diesel', 'b7', 'standard diesel'] },
  B7_PREMIUM: {
    label: 'Premium diesel',
    aliases: ['premium diesel', 'super diesel', 'b7 premium'],
  },
  B10: { label: 'B10 diesel', aliases: ['b10'] },
  HVO: { label: 'HVO renewable diesel', aliases: ['hvo', 'renewable diesel'] },
} as const satisfies Record<string, { label: string; aliases: readonly string[] }>;

export type KnownFuel = keyof typeof FUEL_TYPES;

export const KNOWN_FUELS = Object.keys(FUEL_TYPES) as KnownFuel[];

/** Standard petrol: the default when the caller doesn't say. */
export const DEFAULT_FUEL: KnownFuel = 'E10';

/** A human label for a fuel code, or the code itself when it's one we don't know yet. */
export function fuelLabel(code: string): string {
  return code in FUEL_TYPES ? FUEL_TYPES[code as KnownFuel].label : code;
}

const ALIASES = new Map<string, string>();
for (const code of KNOWN_FUELS) {
  ALIASES.set(code.toLowerCase(), code);
  for (const alias of FUEL_TYPES[code].aliases) ALIASES.set(alias, code);
}

/**
 * The fuel code for what a caller typed: a code ("B7_STANDARD") or a plain name ("diesel").
 * Undefined when nothing matches, so the tool can list the choices.
 */
export function resolveFuel(input: string): string | undefined {
  const key = input
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, ' ');
  return ALIASES.get(key) ?? ALIASES.get(key.replaceAll(' ', '_'));
}

/** What a fuel code must look like: safe in a Table Storage key and in a "fuel|..." key. */
export const FUEL_CODE = /^[A-Z][A-Z0-9_]{1,30}$/;
