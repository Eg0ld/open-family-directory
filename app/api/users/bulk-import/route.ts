import { NextRequest } from 'next/server';
import { getRequestDb } from '@/lib/tenant';
import { getAuth } from 'firebase-admin/auth';
import { requireAdminWithCsrf } from '@/lib/api-auth';
import { applyRateLimit } from '@/lib/upstash-rate-limit';
import crypto from 'crypto';

export const runtime = 'nodejs';

// Generate a secure random password
function generateSecurePassword(): string {
  const length = 16;
  const charset = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789!@#$%^&*';
  const randomBytes = crypto.randomBytes(length);
  let password = '';
  for (let i = 0; i < length; i++) {
    password += charset[randomBytes[i] % charset.length];
  }
  return password;
}

// POST - Bulk import users from CSV (Admin only)
export async function POST(request: NextRequest) {
  // Apply rate limiting
  const { response: rateLimitResponse } = await applyRateLimit(request, 'admin');
  if (rateLimitResponse) return rateLimitResponse;

  // Require admin authentication AND CSRF
  const { response, auth } = await requireAdminWithCsrf(request);
  if (response) return response;

  try {
    const db = await getRequestDb();
    const body = await request.json();
    const { users, defaultPassword } = body;

    if (!users || !Array.isArray(users)) {
      return Response.json({ error: 'Invalid users array' }, { status: 400 });
    }

    // Require explicit password or generate secure random ones
    const useProvidedPassword = defaultPassword && typeof defaultPassword === 'string' && defaultPassword.length >= 8;

    const results = {
      total: users.length,
      created: 0,
      skipped: 0,
      errors: [] as string[],
    };

    // Process each user
    for (const userData of users) {
      try {
        const { firstName, middleName, lastName, nickname, email, email2, email3, phone1, phone2, birthday, address, notes, password } = userData;

        // Skip if no first name, last name, or email
        if (!firstName || !lastName || !email) {
          results.skipped++;
          results.errors.push(`Skipped: Missing required fields for ${firstName} ${lastName} (${email})`);
          continue;
        }

        // Check if user already exists by email
        let existingUser;
        try {
          existingUser = await getAuth().getUserByEmail(email);
          results.skipped++;
          results.errors.push(`Skipped: User ${email} already exists`);
          continue;
        } catch (error: any) {
          // User doesn't exist, proceed with creation
        }

        // Create user in Firebase Auth with secure password
        // Priority: 1) Per-user password from CSV, 2) Provided default password, 3) Generate random
        const userPassword = password || (useProvidedPassword ? defaultPassword : generateSecurePassword());
        const displayName = middleName
          ? `${firstName} ${middleName} ${lastName}`
          : `${firstName} ${lastName}`;

        const authUser = await getAuth().createUser({
          email,
          password: userPassword,
          displayName,
        });

        // Create user document in Firestore
        const firestoreData: any = {
          firstName,
          lastName,
          email,
          role: 'user',
          mailingList: true,
          createdAt: new Date().toISOString(),
          createdBy: 'bulk-import',
        };

        // Add optional fields if they exist
        if (middleName) firestoreData.middleName = middleName;
        if (nickname) firestoreData.nickname = nickname;
        if (email2) firestoreData.email2 = email2;
        if (email3) firestoreData.email3 = email3;
        if (phone1) firestoreData.phone1 = phone1;
        if (phone2) firestoreData.phone2 = phone2;
        if (birthday) firestoreData.birthday = birthday;
        if (address && Object.keys(address).length > 0) firestoreData.address = address;
        if (notes) firestoreData.notes = notes;

        await db.collection('users').doc(authUser.uid).set(firestoreData);

        results.created++;
      } catch (error: any) {
        results.errors.push(`Failed to create user ${userData.email}: ${error.message}`);
      }
    }

    return Response.json({
      success: true,
      results,
    });
  } catch (error: any) {
    console.error('Error bulk importing users:', error);
    return Response.json(
      { error: error.message || 'Failed to bulk import users' },
      { status: 500 }
    );
  }
}
