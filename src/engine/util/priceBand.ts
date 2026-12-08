// A price band read from the OCR text of a scanned advertisement, where the rupee sign is often read
// as a leading "3" or "2" ("PRICE BAND: 3105 TO 111" for "₹105 TO ₹111"). Used by the advertisement
// extractor and by the check on what the language model quotes, so both read a band the same way.

import { parseNumber } from './numbers';

/** The two readings of a price band, with a leading "3"/"2" (a misread rupee sign) removed where
 * only that makes the band legal: floor <= cap <= 120% of the floor (SEBI ICDR). */
export function repairPriceBand(floorRaw: string, capRaw: string): { floor: number; cap: number; notes: string[] } | null {
  const readings = (raw: string) => {
    const out: { v: number; note: string | null }[] = [];
    const v = parseNumber(raw).value;
    if (v !== null) out.push({ v, note: null });
    if (/^[23]\d/.test(raw.replace(/,/g, ''))) {
      const rest = raw.slice(1).replace(/^,/, '');
      const v2 = parseNumber(rest).value;
      if (v2 !== null && v2 > 0) out.push({ v: v2, note: `leading "${raw[0]}" read in place of the rupee sign ("${raw}" -> "${rest}")` });
    }
    return out;
  };
  for (const f of readings(floorRaw))
    for (const c of readings(capRaw))
      if (f.v <= c.v && c.v <= f.v * 1.2 + 1e-9) return { floor: f.v, cap: c.v, notes: [f.note, c.note].filter((n): n is string => !!n) };
  return null;
}

/** "THE FLOOR PRICE IS 52.50 TIMES OF THE FACE VALUE ... AND THE CAP PRICE IS 55.50 TIMES": the floor and
 * cap as multiples of the face value, as a price band advertisement prints them. */
export const BAND_MULTIPLES = /FLOOR PRICE IS ([\d.]+) TIMES (?:OF )?THE FACE VALUE[^.]*?CAP PRICE IS ([\d.]+) TIMES/i;

/**
 * "3181 TO 3191" for "₹181 TO ₹191": a band can be legal with the rupee sign read as a leading digit
 * on both ends. The floor and cap as multiples of the face value, printed in the same advertisement,
 * settle it: the band without that digit is taken if it gives one face value at both multiples and
 * the band as read does not.
 */
export function repairBandByMultiples(floorRaw: string, capRaw: string, band: { floor: number; cap: number }, floorTimes: number, capTimes: number): { floor: number; cap: number } | null {
  const fits = (f: number, c: number) => Math.abs(f / floorTimes - c / capTimes) < 1e-6;
  const strip = (raw: string) => (/^[237]\d{2,}$/.test(raw.replace(/,/g, '')) ? raw.replace(/,/g, '').slice(1) : null);
  const [f2, c2] = [strip(floorRaw), strip(capRaw)];
  return !fits(band.floor, band.cap) && f2 && c2 && fits(+f2, +c2) ? { floor: +f2, cap: +c2 } : null;
}
