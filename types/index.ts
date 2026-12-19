// Core data types for Open Family Directory

export interface FamilyMember {
  id: string;
  firstName: string;
  middleName?: string;
  lastName: string;
  maidenName?: string; // Original family name before marriage
  previousName?: string; // Previous last name (e.g., before name change or marriage)
  gender: 'male' | 'female';
  birthDate?: string; // YYYY-MM-DD format (optional)
  deathDate?: string; // YYYY-MM-DD format
  // Whether the death occurred after sunset. The Hebrew day begins at sunset,
  // so an after-sunset death belongs to the next Hebrew date for yahrzeit purposes.
  deathAfterSunset?: boolean;
  birthPlace?: string;
  // Where the person died (free text, same "City, State/Region, Country"
  // format as birthPlace).
  deathPlace?: string;
  // Legacy free-text burial place. Superseded by `burial`; still read (and
  // parsed, lib/geo/burial.ts) for members not yet migrated, and removed when
  // the edit form saves a structured `burial`.
  burialPlace?: string;
  // Where the person is buried, for yahrzeit visits.
  burial?: BurialInfo;
  marriageDate?: string; // YYYY-MM-DD format - wedding anniversary
  photoUrl?: string;
  biography?: string;
  spouseId?: string;
  spouseName?: string; // Name of spouse if not in the family tree
  // Previous spouse (for remarriage cases - widowed/divorced)
  previousSpouseId?: string;
  previousSpouseName?: string;
  previousMarriageDate?: string; // YYYY-MM-DD format
  parentIds?: string[]; // [fatherId, motherId]
  parentNames?: string[]; // Names of parents if not in the family tree
  // Contact information
  email?: string;
  phone?: string; // Home/primary phone
  cell?: string; // Mobile phone
  fax?: string;
  address?: {
    street?: string;
    city?: string;
    state?: string;
    zip?: string;
    country?: string;
  };
  // Family map. hideFromMap removes every pin for this person; the member can
  // set it for themselves (/api/family/map-visibility) and admins for anyone.
  hideFromMap?: boolean;
  // City-level coordinates, written only by the server (lib/geo) when the
  // place fields change. Never street level: see lib/geo/places.ts.
  geo?: MemberGeo;
  createdAt: string;
  createdBy: string;
  updatedAt: string;
  updatedBy: string;
}

export interface BurialInfo {
  cemetery?: string; // e.g. "Mount Hebron Cemetery"
  city?: string; // city / region / country: what the map pin is geocoded from (city level)
  region?: string;
  country?: string;
  section?: string; // where in the cemetery: section / block, row, plot or grave number
  row?: string;
  plot?: string;
  hebrewName?: string; // the name as written on the stone
  notes?: string; // directions, society / chevra, anything else
}

export type GeoKind = 'home' | 'birth' | 'death' | 'burial';

export interface GeoPin {
  key: string; // normalised "city, region, country" the pin was geocoded from
  label: string; // human label for the place (never a street)
  lat: number; // rounded to city level
  lng: number;
}

export type MemberGeo = Partial<Record<GeoKind, GeoPin>>;

export interface User {
  id: string;
  firstName: string;
  middleName?: string;
  lastName: string;
  nickname?: string;
  email: string;
  email2?: string;
  email3?: string;
  phone1?: string;
  phone2?: string;
  birthday?: string;
  address?: {
    street?: string;
    city?: string;
    region?: string;
    postalCode?: string;
    country?: string;
  };
  notes?: string;
  role: 'admin' | 'user';
  mailingList: boolean;
  // When the monthly-email switch last changed, and whether the member or an admin changed it
  mailingListChangedAt?: string;
  mailingListChangedBy?: 'self' | 'admin';
  createdAt: string;
  createdBy: string;
  // Link to family member profile (optional)
  familyMemberId?: string;
  // Whether user has created a Firebase Auth account
  hasAccount?: boolean;
  // Firebase Auth UID (set when user creates account)
  authUid?: string;
}

export interface FamilyTree {
  id: string;
  name: string;
  generation: number;
  spouse?: FamilyTree;
  children: FamilyTree[];
  data: FamilyMember;
}

export interface BirthdayInfo {
  member: FamilyMember;
  age: number;
  day: number;
}

export interface YahrzeitInfo {
  member: FamilyMember;
  day: number; // day of the Gregorian month the yahrzeit falls on
  date: string; // YYYY-MM-DD of the yahrzeit observance
  hebrewDate: string; // e.g. "13 Kislev"
  years: number; // years since passing
}

export interface EmailProgress {
  total: number;
  sent: number;
  failed: number;
  /** Already had this month's email (the delivery ledger), so not sent again. */
  skipped?: number;
  current: string;
  status: 'idle' | 'sending' | 'completed' | 'error';
  errors: string[];
}

export interface SMTPConfig {
  host: string;
  port: number;
  user: string;
  password: string;
  fromName: string;
  fromEmail: string;
  replyToEmail?: string;
  replyToName?: string;
  /** Set: mail goes through this Amazon SES role instead of the server above. */
  sesRole?: { arn: string; region: string } | null;
}

export interface ThemeSettings {
  siteName: string;
  colors: {
    primary: string;
    secondary: string;
    accent: string;
    text: string;
    background: string;
  };
  fonts?: {
    display: string;
    body: string;
  };
  // ID of the family member who should be the root of the tree
  rootMemberId?: string;
  updatedAt?: string;
}
