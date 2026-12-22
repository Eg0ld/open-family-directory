import { NextRequest } from 'next/server';
import { adminDb } from '@/lib/firebase/admin';
import { verifyAuth, unauthorizedResponse } from '@/lib/api-auth';
import { applyRateLimit } from '@/lib/upstash-rate-limit';
import { renderToBuffer } from '@react-pdf/renderer';
import { DirectoryPDF } from '@/lib/pdf/directory-template';
import type { FamilyMember } from '@/types';
import { auditAction } from '@/lib/audit-log';
import type { QueryDocumentSnapshot } from 'firebase-admin/firestore';
import { familyConfig } from '@/family.config';
import { featureOff } from '@/lib/feature-gate';

export const runtime = 'nodejs';
export const maxDuration = 60; // Allow up to 60 seconds for PDF generation

// GET - Generate and download PDF (Authenticated users)
export async function GET(request: NextRequest) {
  const off = featureOff('pdf');
  if (off) return off;

  // Apply rate limiting (strict for expensive operation)
  const { response: rateLimitResponse } = await applyRateLimit(request, 'sensitive');
  if (rateLimitResponse) return rateLimitResponse;

  // Require authentication
  const auth = await verifyAuth(request);
  if (!auth.authenticated) {
    return unauthorizedResponse(auth.error);
  }

  try {
    // Get all family members
    const membersSnapshot = await adminDb.collection('familyMembers').get();
    const familyMembers: FamilyMember[] = membersSnapshot.docs.map((doc: QueryDocumentSnapshot) => ({
      id: doc.id,
      ...doc.data(),
    })) as FamilyMember[];

    // Get site name and root member from theme settings
    let siteName = familyConfig.siteName;
    let rootMemberId: string | undefined = familyConfig.rootMemberId;
    try {
      const themeDoc = await adminDb.collection('settings').doc('theme').get();
      if (themeDoc.exists) {
        const themeData = themeDoc.data();
        if (themeData?.siteName) {
          siteName = themeData.siteName;
        }
        if (themeData?.rootMemberId) {
          rootMemberId = themeData.rootMemberId;
        }
      }
    } catch (e) {
      // Use defaults
    }

    // Generate PDF
    const pdfBuffer = await renderToBuffer(
      DirectoryPDF({ familyMembers, siteName, rootMemberId })
    );

    // Generate filename with date
    const date = new Date().toISOString().split('T')[0];
    // siteName is admin-editable and goes into a response header: allow only
    // [A-Za-z0-9_-] so quotes, CR/LF or ';' cannot break out of the
    // Content-Disposition value. "Smith Family Directory" still becomes
    // "Smith_Family_Directory".
    const safeName = siteName.replace(/[^a-zA-Z0-9_-]/g, '_').replace(/_+/g, '_').slice(0, 64);
    const filename = `${safeName}_${date}.pdf`;

    // Any member may download the directory; each download is recorded.
    await auditAction(request, { userId: auth.userId, email: auth.email }, 'data.pdf', {
      targetType: 'directory',
      details: { format: 'pdf', familyMembers: familyMembers.length },
    });

    // Convert Buffer to Uint8Array for Response compatibility
    const uint8Array = new Uint8Array(pdfBuffer);

    // Return PDF as download
    return new Response(uint8Array, {
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Content-Length': pdfBuffer.length.toString(),
      },
    });
  } catch (error: unknown) {
    // Details stay in the server log; the client gets a generic message.
    console.error('Error generating PDF:', error);
    return Response.json({ error: 'Failed to generate PDF' }, { status: 500 });
  }
}
