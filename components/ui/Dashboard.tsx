'use client';

import { useState } from 'react';
import { useAuth } from '@/components/auth/AuthContext';
import { useFamily } from '@/components/family/FamilyContext';
import { authFetch } from '@/lib/api-client';
import FamilyTreeView from './FamilyTreeView';
import UserManagement from '@/components/admin/UserManagement';
import BirthdayMailer from '@/components/admin/BirthdayMailer';
import FamilyMemberManagement from '@/components/admin/FamilyMemberManagement';
import ThemeSettings from '@/components/admin/ThemeSettings';
import DataTools from '@/components/admin/DataTools';
import BiographyGenerator from '@/components/admin/BiographyGenerator';
import { familyConfig } from '@/family.config';
type View = 'tree' | 'admin';
type AdminTab = 'family' | 'users' | 'mailer' | 'biographies' | 'theme' | 'validation';

export default function Dashboard() {
  const { userData, logout, isAdmin, isActualAdmin, viewAsUser, toggleViewAsUser, idleWarning } = useAuth();
  const { loading, refreshData } = useFamily();
  const [activeView, setActiveView] = useState<View>('tree');
  const [adminTab, setAdminTab] = useState<AdminTab>('family');
  const [downloadingPdf, setDownloadingPdf] = useState(false);

  // Handle view switching - refresh data when going back to tree from admin
  function handleViewSwitch() {
    if (activeView === 'admin') {
      // Switching from admin to tree - force refresh to show any changes
      refreshData(true);
      setActiveView('tree');
    } else {
      setActiveView('admin');
    }
  }

  async function handleLogout() {
    try {
      await logout();
    } catch (error) {
      console.error('Error logging out:', error);
    }
  }

  async function handleDownloadPdf() {
    setDownloadingPdf(true);
    try {
      const response = await authFetch('/api/generate-pdf');
      if (!response.ok) {
        const error = await response.json();
        throw new Error(error.error || 'Failed to generate PDF');
      }

      // Get the filename from Content-Disposition header or use default
      const contentDisposition = response.headers.get('Content-Disposition');
      let filename = `${familyConfig.siteName.replace(/\s+/g, '_')}.pdf`;
      if (contentDisposition) {
        const match = contentDisposition.match(/filename="(.+)"/);
        if (match) filename = match[1];
      }

      // Download the PDF
      const blob = await response.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);
    } catch (error) {
      console.error('Error downloading PDF:', error);
      alert('Failed to download PDF. Please try again.');
    } finally {
      setDownloadingPdf(false);
    }
  }

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center heritage-pattern">
        <div className="text-center">
          <div className="inline-block animate-spin rounded-full h-16 w-16 border-t-4 border-b-4 border-primary mb-4"></div>
          <p className="text-xl font-display text-text">Loading family data...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen heritage-pattern">
      {/* Header */}
      <header className="bg-white shadow-sm border-b border-accent/10">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex justify-between items-center h-16">
            <button
              onClick={() => {
                if (activeView === 'admin') {
                  refreshData(true); // Force refresh when leaving admin
                }
                setActiveView('tree');
              }}
              className="flex items-center gap-3 hover:opacity-80 transition-opacity"
            >
              <h1 className="text-2xl font-display font-bold text-primary">{familyConfig.siteName}</h1>
            </button>
            <div className="flex items-center gap-4">
              <span className="text-sm text-text/60 hidden sm:block">
                Welcome, {userData?.firstName || 'Guest'}
              </span>
              {familyConfig.featureFlags.pdfEnabled && (
                <button
                  onClick={handleDownloadPdf}
                  disabled={downloadingPdf}
                  className="flex items-center gap-1.5 text-sm text-text/60 hover:text-primary transition-colors disabled:opacity-50"
                  title="Download Directory PDF"
                >
                  {downloadingPdf ? (
                    <svg className="w-4 h-4 animate-spin" fill="none" viewBox="0 0 24 24">
                      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                    </svg>
                  ) : (
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                    </svg>
                  )}
                  <span className="hidden sm:inline">{downloadingPdf ? 'Generating...' : 'Download PDF'}</span>
                </button>
              )}
              {/* View as User toggle - only for actual admins */}
              {isActualAdmin && (
                <button
                  onClick={() => {
                    toggleViewAsUser();
                    // If enabling preview mode, go back to tree view
                    if (!viewAsUser && activeView === 'admin') {
                      setActiveView('tree');
                    }
                  }}
                  className={`flex items-center gap-2 px-3 py-1.5 rounded-md text-sm font-medium transition-colors ${
                    viewAsUser
                      ? 'bg-amber-100 text-amber-700 border border-amber-300'
                      : 'text-text/60 hover:text-text hover:bg-gray-100'
                  }`}
                  title={viewAsUser ? 'Exit user preview mode' : 'Preview as regular user'}
                >
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" />
                  </svg>
                  <span className="hidden sm:inline">{viewAsUser ? 'Exit Preview' : 'View as User'}</span>
                </button>
              )}
              {isAdmin && (
                <button
                  onClick={handleViewSwitch}
                  className={`px-3 py-1.5 rounded-md text-sm font-medium transition-colors ${
                    activeView === 'admin'
                      ? 'bg-primary text-white'
                      : 'text-text/70 hover:text-text hover:bg-gray-100'
                  }`}
                >
                  {activeView === 'admin' ? 'Family Tree' : 'Admin Panel'}
                </button>
              )}
              <button
                onClick={handleLogout}
                className="flex items-center gap-1.5 text-sm text-text/60 hover:text-text transition-colors"
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1" />
                </svg>
                <span className="hidden sm:inline">Sign out</span>
              </button>
            </div>
          </div>
        </div>
      </header>

      {/* Preview Mode Banner */}
      {viewAsUser && (
        <div className="bg-amber-500 text-white py-2 px-4 text-center text-sm font-medium flex items-center justify-center gap-2">
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" />
          </svg>
          Viewing as regular user — Edit buttons and Admin Panel are hidden
          <button
            onClick={toggleViewAsUser}
            className="ml-2 px-2 py-0.5 bg-white/20 hover:bg-white/30 rounded text-xs font-semibold transition-colors"
          >
            Exit Preview
          </button>
        </div>
      )}

      {/* Idle Warning Banner */}
      {idleWarning && !viewAsUser && (
        <div className="bg-amber-500 text-white py-2 px-4 text-center text-sm font-medium">
          ⚠️ Your session will expire due to inactivity in less than 1 minute. Move your mouse or press a key to stay logged in.
        </div>
      )}

      {/* Main Content */}
      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        {activeView === 'tree' && <FamilyTreeView />}
        {activeView === 'admin' && isAdmin && (
          <div className="space-y-6">
            {/* Admin Tabs */}
            <div className="bg-white rounded-lg shadow-sm border border-gray-100 p-1 inline-flex gap-1 flex-wrap">
              {[
                { key: 'family', label: 'Family Tree Info' },
                { key: 'users', label: 'Directory Users' },
                ...(familyConfig.featureFlags.emailsEnabled
                  ? [{ key: 'mailer', label: 'Monthly Email Management' }]
                  : []),
                { key: 'biographies', label: 'Biography Generator' },
                { key: 'theme', label: 'Theme & Design Settings' },
                { key: 'validation', label: 'Data Tools' },
              ].map((tab) => (
                <button
                  key={tab.key}
                  onClick={() => setAdminTab(tab.key as AdminTab)}
                  className={`px-4 py-2 rounded-md text-sm font-medium transition-colors ${
                    adminTab === tab.key
                      ? 'bg-primary text-white shadow-sm'
                      : 'text-text/70 hover:text-text hover:bg-gray-50'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {/* Admin Content */}
            {adminTab === 'family' && <FamilyMemberManagement />}
            {adminTab === 'users' && <UserManagement />}
            {adminTab === 'mailer' && familyConfig.featureFlags.emailsEnabled && <BirthdayMailer />}
            {adminTab === 'biographies' && <BiographyGenerator />}
            {adminTab === 'theme' && <ThemeSettings />}
            {adminTab === 'validation' && <DataTools />}
          </div>
        )}
      </main>
    </div>
  );
}
