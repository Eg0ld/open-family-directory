'use client';

import { useState } from 'react';
import { authFetch } from '@/lib/api-client';

interface BiographyPreview {
  id: string;
  name: string;
  currentBiography: string | null;
  generatedBiography: string;
  hasChanges: boolean;
}

export default function BiographyGenerator() {
  const [previews, setPreviews] = useState<BiographyPreview[]>([]);
  const [loading, setLoading] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [showOnlyChanges, setShowOnlyChanges] = useState(true);

  const fetchPreviews = async () => {
    setLoading(true);
    setError(null);
    setSuccess(null);

    try {
      const res = await authFetch('/api/admin/generate-biographies');
      const data = await res.json();

      if (!res.ok) {
        throw new Error(data.error || 'Failed to generate previews');
      }

      setPreviews(data.biographies);
      // Select all by default
      setSelectedIds(new Set(data.biographies.map((b: BiographyPreview) => b.id)));
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const applyBiographies = async () => {
    // Only apply to members that are both selected AND in the current filtered view
    const idsToApply = filteredPreviews
      .filter(p => selectedIds.has(p.id))
      .map(p => p.id);

    if (idsToApply.length === 0) {
      setError('Please select at least one member');
      return;
    }

    setApplying(true);
    setError(null);
    setSuccess(null);

    try {
      const res = await authFetch('/api/admin/generate-biographies', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          memberIds: idsToApply,
          overwriteExisting: true, // Always overwrite when applying
        }),
      });
      const data = await res.json();

      if (!res.ok) {
        throw new Error(data.error || 'Failed to apply biographies');
      }

      setSuccess(`Updated ${data.updated} biographies${data.skippedCount > 0 ? `, skipped ${data.skippedCount}` : ''}`);
      // Refresh previews
      fetchPreviews();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setApplying(false);
    }
  };

  const toggleSelection = (id: string) => {
    const newSelected = new Set(selectedIds);
    if (newSelected.has(id)) {
      newSelected.delete(id);
    } else {
      newSelected.add(id);
    }
    setSelectedIds(newSelected);
  };

  const selectAll = () => {
    const filtered = filteredPreviews;
    setSelectedIds(new Set(filtered.map(b => b.id)));
  };

  const selectNone = () => {
    setSelectedIds(new Set());
  };

  const filteredPreviews = showOnlyChanges
    ? previews.filter(p => p.hasChanges || !p.currentBiography)
    : previews;

  // Count only selected members that are in the current filtered view
  const selectedInFilteredCount = filteredPreviews.filter(p => selectedIds.has(p.id)).length;

  return (
    <div className="space-y-6">
      <div className="card">
        <div className="flex items-center justify-between mb-6">
          <div>
            <h2 className="text-2xl font-display">Biography Generator</h2>
            <p className="text-text/70 mt-1">
              Automatically generate biographies based on family data (birth, parents, siblings, marriage, children, death)
            </p>
          </div>
          <button
            onClick={fetchPreviews}
            disabled={loading}
            className="btn-primary"
          >
            {loading ? 'Loading...' : 'Preview Biographies'}
          </button>
        </div>

      {error && (
        <div className="p-4 bg-red-50 border border-red-200 rounded-md text-red-700">
          {error}
        </div>
      )}

      {success && (
        <div className="p-4 bg-green-50 border border-green-200 rounded-md text-green-700">
          {success}
        </div>
      )}

      {previews.length > 0 && (
        <>
          <div className="flex items-center justify-between border-b pb-4">
            <div className="flex items-center gap-4">
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={showOnlyChanges}
                  onChange={(e) => setShowOnlyChanges(e.target.checked)}
                  className="rounded border-gray-300"
                />
                <span className="text-sm font-ui">Show only members needing updates</span>
              </label>
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={selectAll}
                className="text-sm text-primary hover:underline font-ui"
              >
                Select All ({filteredPreviews.length})
              </button>
              <span className="text-text/30">|</span>
              <button
                onClick={selectNone}
                className="text-sm text-primary hover:underline font-ui"
              >
                Select None
              </button>
            </div>
          </div>

          <div className="text-sm text-gray-600 mb-2">
            {selectedInFilteredCount} of {filteredPreviews.length} members selected
          </div>

          <div className="space-y-4 max-h-[600px] overflow-y-auto">
            {filteredPreviews.map((preview) => (
              <div
                key={preview.id}
                className={`border rounded-lg p-4 ${
                  selectedIds.has(preview.id)
                    ? 'border-blue-500 bg-blue-50'
                    : 'border-gray-200'
                }`}
              >
                <div className="flex items-start gap-3">
                  <input
                    type="checkbox"
                    checked={selectedIds.has(preview.id)}
                    onChange={() => toggleSelection(preview.id)}
                    className="mt-1 rounded border-gray-300"
                  />
                  <div className="flex-1">
                    <div className="flex items-center justify-between mb-2">
                      <h4 className="font-medium">{preview.name}</h4>
                      {preview.hasChanges && (
                        <span className="text-xs bg-yellow-100 text-yellow-800 px-2 py-1 rounded">
                          Has changes
                        </span>
                      )}
                      {!preview.currentBiography && (
                        <span className="text-xs bg-green-100 text-green-800 px-2 py-1 rounded">
                          New
                        </span>
                      )}
                    </div>

                    {preview.currentBiography && (
                      <div className="mb-3">
                        <div className="text-xs text-gray-500 mb-1">Current:</div>
                        <div className="text-sm text-gray-700 bg-gray-100 p-2 rounded">
                          {preview.currentBiography}
                        </div>
                      </div>
                    )}

                    <div>
                      <div className="text-xs text-gray-500 mb-1">Generated:</div>
                      <div className="text-sm text-gray-900 bg-white p-2 rounded border">
                        {preview.generatedBiography}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            ))}
          </div>

          <div className="flex justify-end pt-4 border-t">
            <button
              onClick={applyBiographies}
              disabled={applying || selectedInFilteredCount === 0}
              className="btn-primary"
            >
              {applying ? 'Applying...' : `Apply to ${selectedInFilteredCount} Members`}
            </button>
          </div>
        </>
      )}

      {!loading && previews.length === 0 && (
        <div className="text-center text-text/60 py-8 font-ui">
          Click "Preview Biographies" to see generated biographies for all family members
        </div>
      )}
      </div>
    </div>
  );
}
