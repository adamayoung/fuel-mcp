/**
 * Fuel Finder's fuel grade codes. The regulations don't fix the list ("grades of motor fuel
 * usually offered for sale"), so an unknown code is passed through, never dropped.
 */
export const FUEL_TYPES = {
  E10: {
    label: 'Unleaded petrol (E10)',
    aliases: [
      'unleaded',
      'petrol',
      'e10',
      'regular',
      'unleaded petrol',
      'regular unleaded',
      'regular petrol',
      'standard unleaded',
      'standard petrol',
    ],
  },
  E5: {
    label: 'Super unleaded petrol (E5)',
    aliases: [
      'super',
      'super unleaded',
      'premium unleaded',
      'premium petrol',
      'e5',
      'super petrol',
      'super unleaded petrol',
      'premium unleaded petrol',
    ],
  },
  B7_STANDARD: {
    label: 'Diesel (B7)',
    aliases: ['diesel', 'b7', 'standard diesel', 'regular diesel', 'derv'],
  },
  B7_PREMIUM: {
    label: 'Premium diesel',
    aliases: ['premium diesel', 'super diesel', 'b7 premium'],
  },
  B10: { label: 'B10 diesel', aliases: ['b10'] },
  HVO: { label: 'HVO renewable diesel', aliases: ['hvo', 'renewable diesel', 'hvo diesel'] },
} as const satisfies Record<string, { label: string; aliases: readonly string[] }>;

export type KnownFuel = keyof typeof FUEL_TYPES;

export const KNOWN_FUELS = Object.keys(FUEL_TYPES) as KnownFuel[];

/** Standard petrol: the default when the caller doesn't say. */
export const DEFAULT_FUEL: KnownFuel = 'E10';

/** A human label for a fuel code, or the code itself when it's one we don't know yet. */
export function fuelLabel(code: string): string {
  return code in FUEL_TYPES ? FUEL_TYPES[code as KnownFuel].label : code;
}

/** Lower case with single spaces for everything else: "Diesel (B7)" and "diesel-b7" are "diesel b7". */
function fuelKey(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

const ALIASES = new Map<string, string>();
for (const code of KNOWN_FUELS) {
  ALIASES.set(code.toLowerCase(), code);
  for (const alias of FUEL_TYPES[code].aliases) ALIASES.set(alias, code);
  ALIASES.set(fuelKey(FUEL_TYPES[code].label), code);
}

/**
 * The fuel code for what a caller typed: a code ("B7_STANDARD"), a plain name ("diesel") or one
 * of our own labels ("Diesel (B7)"), which assistants send back. A name we don't list still
 * resolves when it carries the grade ("E5 97 octane", "B7 premium"). Undefined when nothing
 * matches, so the tool can list the choices.
 */
export function resolveFuel(input: string): string | undefined {
  const key = fuelKey(input);
  const known = ALIASES.get(key) ?? ALIASES.get(key.replaceAll(' ', '_'));
  if (known !== undefined) return known;
  const parts = key.split(' ');
  const grades = (['e10', 'e5', 'b10', 'hvo'] as const).filter((grade) => parts.includes(grade));
  if (grades.length === 1) return grades[0]?.toUpperCase();
  if (grades.length === 0 && parts.includes('b7')) {
    return parts.includes('premium') || parts.includes('super') ? 'B7_PREMIUM' : 'B7_STANDARD';
  }
  return undefined;
}

/** Things people ask a forecourt for that Fuel Finder has no prices for. */
const NOT_REPORTED = new Map<string, string>(
  [
    ['LPG', ['lpg', 'autogas']],
    ['Electric charging', ['electric', 'ev', 'ev charging', 'electricity', 'charging']],
    ['AdBlue', ['adblue']],
    ['Red diesel', ['red diesel', 'gas oil']],
    ['Hydrogen', ['hydrogen']],
    ['Kerosene', ['kerosene', 'heating oil', 'paraffin']],
  ].flatMap(([name, keys]) => (keys as string[]).map((key) => [key, name as string] as const)),
);

/** "LPG" for "lpg" or "Autogas": a name for something Fuel Finder doesn't report, else undefined. */
export function notReported(input: string): string | undefined {
  return NOT_REPORTED.get(fuelKey(input));
}

/** What a fuel code must look like: safe in a Table Storage key and in a "fuel|..." key. */
export const FUEL_CODE = /^[A-Z][A-Z0-9_]{1,30}$/;
