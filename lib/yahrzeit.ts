// Yahrzeit (Hebrew memorial anniversary) calculations.
//
// A yahrzeit falls on the Hebrew calendar anniversary of the date of death.
// Because the Hebrew day begins at sunset, a death that occurred after sunset
// belongs to the NEXT Hebrew day — the `deathAfterSunset` flag on a family
// member shifts the Hebrew death date forward by one day.
//
// Built on @hebcal/hdate, which implements the customary rules for
// anniversaries in leap years and months of varying length (Cheshvan/Kislev,
// Adar I/II, 30 Cheshvan, 30 Kislev, etc.).

import { HDate } from '@hebcal/core';
import { getYahrzeit } from '@hebcal/hdate';
import type { FamilyMember, YahrzeitInfo } from '@/types';

// Parse YYYY-MM-DD as a local date (avoiding timezone issues)
export function parseLocalDate(dateString: string): Date {
  const [year, month, day] = dateString.split('-').map(Number);
  return new Date(year, month - 1, day);
}

// Placeholder death dates (January 1st) mean "year known, exact date unknown"
// and cannot produce a meaningful yahrzeit.
export function hasUsableDeathDate(member: FamilyMember): boolean {
  if (!member.deathDate) return false;
  const d = parseLocalDate(member.deathDate);
  return !(d.getMonth() === 0 && d.getDate() === 1);
}

// The Gregorian date whose Hebrew day the death belongs to.
// After sunset, the Hebrew calendar has already rolled to the next day.
function effectiveDeathDate(deathDate: string, afterSunset?: boolean): Date {
  const d = parseLocalDate(deathDate);
  if (afterSunset) d.setDate(d.getDate() + 1);
  return d;
}

// Hebrew date of death, e.g. "13 Kislev 5747"
export function getHebrewDeathDate(deathDate: string, afterSunset?: boolean): HDate {
  return new HDate(effectiveDeathDate(deathDate, afterSunset));
}

// Short Hebrew date without the year, e.g. "13 Kislev"
export function formatHebrewDate(hd: HDate): string {
  return `${hd.getDate()} ${hd.getMonthName()}`;
}

// Next yahrzeit on or after `from` (defaults to today).
// Returns null if the death date is missing/placeholder or hebcal cannot
// compute an anniversary yet (e.g. death in the current Hebrew year).
export function getNextYahrzeit(
  member: FamilyMember,
  from: Date = new Date()
): YahrzeitInfo | null {
  if (!hasUsableDeathDate(member)) return null;
  const death = effectiveDeathDate(member.deathDate!, member.deathAfterSunset);
  const fromMidnight = new Date(from.getFullYear(), from.getMonth(), from.getDate());
  const hyear = new HDate(fromMidnight).getFullYear();
  for (let i = 0; i < 3; i++) {
    const g = getYahrzeit(hyear + i, death);
    if (g && g >= fromMidnight) {
      return buildInfo(member, g, death);
    }
  }
  return null;
}

// All yahrzeits falling within a specific Gregorian month (0-11) of `year`.
export function getYahrzeitsInMonth(
  members: FamilyMember[],
  year: number,
  month: number
): YahrzeitInfo[] {
  const monthStart = new Date(year, month, 1);
  const monthEnd = new Date(year, month + 1, 0);
  // A Gregorian month can straddle a Hebrew year boundary (around Rosh Hashanah)
  const hyears = [...new Set([
    new HDate(monthStart).getFullYear(),
    new HDate(monthEnd).getFullYear(),
  ])];

  const result: YahrzeitInfo[] = [];
  for (const member of members) {
    if (!hasUsableDeathDate(member)) continue;
    const death = effectiveDeathDate(member.deathDate!, member.deathAfterSunset);
    for (const hy of hyears) {
      const g = getYahrzeit(hy, death);
      if (g && g.getFullYear() === year && g.getMonth() === month) {
        result.push(buildInfo(member, g, death));
        break;
      }
    }
  }
  return result.sort((a, b) => a.day - b.day);
}

function buildInfo(member: FamilyMember, gregDate: Date, death: Date): YahrzeitInfo {
  const yahrzeitHD = new HDate(gregDate);
  const deathHD = new HDate(death);
  const pad = (n: number) => String(n).padStart(2, '0');
  return {
    member,
    day: gregDate.getDate(),
    date: `${gregDate.getFullYear()}-${pad(gregDate.getMonth() + 1)}-${pad(gregDate.getDate())}`,
    hebrewDate: formatHebrewDate(yahrzeitHD),
    years: yahrzeitHD.getFullYear() - deathHD.getFullYear(),
  };
}
