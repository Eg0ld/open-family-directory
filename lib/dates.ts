/**
 * Date helpers for YYYY-MM-DD strings.
 *
 * `new Date('YYYY-MM-DD')` reads the string as UTC midnight, so anywhere west
 * of UTC it displays as the day before. Always parse with `parseLocalDate`.
 */

/** Parse a YYYY-MM-DD string as a local date (never shifts a day). */
export function parseLocalDate(dateString: string): Date {
  const [year, month, day] = dateString.split('-').map(Number);
  return new Date(year, month - 1, day);
}

/**
 * Age a person turns on their birthday in `month` (0-11), counted from `now`.
 * The birthday falls this year if `month` has not passed yet, otherwise next
 * year (for example, January birthdays previewed or sent in December).
 */
export function ageOnNextBirthday(
  birthDate: string | Date,
  month: number,
  now: Date = new Date()
): number {
  const birth = typeof birthDate === 'string' ? parseLocalDate(birthDate) : birthDate;
  const birthdayYear = month >= now.getMonth() ? now.getFullYear() : now.getFullYear() + 1;
  return birthdayYear - birth.getFullYear();
}
