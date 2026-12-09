'use client';

import { useState } from 'react';
import MissingInfoMembers from './MissingInfoMembers';
import UserMemberLinker from './UserMemberLinker';
import AuditLogs from './AuditLogs';

type DataToolsTab = 'missing-info' | 'linking' | 'audit-logs';

export default function DataTools() {
  const [activeTab, setActiveTab] = useState<DataToolsTab>('missing-info');

  return (
    <div className="space-y-6">
      {/* Sub-tabs for Data Tools */}
      <div className="flex gap-2 border-b border-gray-200 pb-2 flex-wrap">
        <button
          onClick={() => setActiveTab('missing-info')}
          className={`px-4 py-2 rounded-lg text-sm font-medium transition-colors ${
            activeTab === 'missing-info'
              ? 'bg-primary text-white'
              : 'bg-gray-100 text-text/70 hover:text-text hover:bg-gray-200'
          }`}
        >
          Missing Info
        </button>
        <button
          onClick={() => setActiveTab('linking')}
          className={`px-4 py-2 rounded-lg text-sm font-medium transition-colors ${
            activeTab === 'linking'
              ? 'bg-primary text-white'
              : 'bg-gray-100 text-text/70 hover:text-text hover:bg-gray-200'
          }`}
        >
          User-Family Linking
        </button>
        <button
          onClick={() => setActiveTab('audit-logs')}
          className={`px-4 py-2 rounded-lg text-sm font-medium transition-colors ${
            activeTab === 'audit-logs'
              ? 'bg-primary text-white'
              : 'bg-gray-100 text-text/70 hover:text-text hover:bg-gray-200'
          }`}
        >
          Audit Logs
        </button>
      </div>

      {/* Content */}
      {activeTab === 'missing-info' && <MissingInfoMembers />}
      {activeTab === 'linking' && <UserMemberLinker />}
      {activeTab === 'audit-logs' && <AuditLogs />}
    </div>
  );
}
