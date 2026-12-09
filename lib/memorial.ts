import { familyConfig } from '@/family.config';

/** The configured memorial line, with `{pronoun}` filled in by gender. */
export function memorialLine(
  gender?: 'male' | 'female' | string,
  line: string = familyConfig.memorial.line
): string {
  const pronoun = gender === 'female' ? 'her' : gender === 'male' ? 'his' : 'their';
  return line.replace(/\{pronoun\}/g, pronoun);
}

/** Marker plus a trailing space for use before a name, or '' when none is set. */
export function memorialPrefix(marker: string = familyConfig.memorial.marker): string {
  return marker ? `${marker} ` : '';
}
