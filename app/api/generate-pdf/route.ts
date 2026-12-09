import { NextRequest } from 'next/server';
import { getRequestDb } from '@/lib/tenant';
import { verifyAuth, unauthorizedResponse, forbiddenResponse } from '@/lib/api-auth';
import { applyRateLimit } from '@/lib/upstash-rate-limit';
import { renderToBuffer } from '@react-pdf/renderer';
import { DirectoryPDF } from '@/lib/pdf/directory-template';
import type { FamilyMember } from '@/types';
import { familyConfig } from '@/family.config';

export const runtime = 'nodejs';
export const maxDuration = 60; // Allow up to 60 seconds for PDF generation

// GET - Generate and download PDF (Authenticated users)
export async function GET(request: NextRequest) {
  // Apply rate limiting (strict for expensive operation)
  const { response: rateLimitResponse } = await applyRateLimit(request, 'sensitive');
  if (rateLimitResponse) return rateLimitResponse;

  // Require authentication
  const auth = await verifyAuth(request);
  if (!auth.authenticated) {
    return auth.forbidden ? forbiddenResponse(auth.error) : unauthorizedResponse(auth.error);
  }

  try {
    const db = await getRequestDb();
    // Get all family members
    const membersSnapshot = await db.collection('familyMembers').get();
    const familyMembers: FamilyMember[] = membersSnapshot.docs.map((doc: any) => ({
      id: doc.id,
      ...doc.data(),
    })) as FamilyMember[];

    // Get site name and root member from theme settings
    let siteName = familyConfig.siteName;
    let rootMemberId: string | undefined;
    try {
      const themeDoc = await db.collection('settings').doc('theme').get();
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
    const safeName = siteName.replace(/[^a-zA-Z0-9_-]/g, '_').replace(/_+/g, '_').slice(0, 64);
    const filename = `${safeName}_${date}.pdf`;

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
  } catch (error: any) {
    console.error('Error generating PDF:', error);
    return Response.json({ error: 'Failed to generate PDF' }, { status: 500 });
  }
}
