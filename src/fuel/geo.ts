const EARTH_RADIUS_MILES = 3958.8;

/** Great-circle distance in miles. Under a millisecond for every UK forecourt. */
export function distanceMiles(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLon = (lon2 - lon1) * rad;
  const a =
    Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_MILES * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** Roughly the UK, Channel Islands and Isle of Man. */
export function inUk(lat: number, lon: number): boolean {
  return lat >= 49.8 && lat <= 60.9 && lon >= -8.7 && lon <= 1.8;
}

/** "TT1 1AA" -> "TT": the postcode area, the DailyStats partition for a place. */
export function postcodeArea(postcode: string | undefined): string | undefined {
  const match = /^([A-Z]{1,2})\d/.exec((postcode ?? '').trim().toUpperCase());
  return match?.[1];
}
