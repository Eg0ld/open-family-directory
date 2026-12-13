'use client';

import { useState } from 'react';
import Papa from 'papaparse';
import { authFetch } from '@/lib/api-client';

interface CSVRow {
  'First Name': string;
  'Middle Name': string;
  'Last Name': string;
  'Nickname': string;
  'E-mail 1 - Value': string;
  'E-mail 2 - Value': string;
  'E-mail 3 - Value': string;
  'Phone 1 - Value': string;
  'Phone 2 - Value': string;
  'Birthday': string;
  'Address 1 - Street': string;
  'Address 1 - City': string;
  'Address 1 - Region': string;
  'Address 1 - Postal Code': string;
  'Address 1 - Country': string;
  'Notes': string;
}

export default function BulkImport() {
  const [file, setFile] = useState<File | null>(null);
  const [users, setUsers] = useState<any[]>([]);
  const [importing, setImporting] = useState(false);
  const [results, setResults] = useState<any>(null);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  function showMessage(type: 'success' | 'error', text: string) {
    setMessage({ type, text });
    setTimeout(() => setMessage(null), 5000);
  }

  function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const selectedFile = e.target.files?.[0];
    if (selectedFile) {
      setFile(selectedFile);
      parseCSV(selectedFile);
    }
  }

  function parseCSV(file: File) {
    Papa.parse(file, {
      header: true,
      skipEmptyLines: true,
      complete: (results) => {
        const parsedUsers = results.data.map((row: any) => {
          const csvRow = row as CSVRow;

          // Parse address
          const address: any = {};
          if (csvRow['Address 1 - Street']) address.street = csvRow['Address 1 - Street'];
          if (csvRow['Address 1 - City']) address.city = csvRow['Address 1 - City'];
          if (csvRow['Address 1 - Region']) address.region = csvRow['Address 1 - Region'];
          if (csvRow['Address 1 - Postal Code']) address.postalCode = csvRow['Address 1 - Postal Code'];
          if (csvRow['Address 1 - Country']) address.country = csvRow['Address 1 - Country'];

          return {
            firstName: csvRow['First Name'],
            middleName: csvRow['Middle Name'],
            lastName: csvRow['Last Name'],
            nickname: csvRow['Nickname'],
            email: csvRow['E-mail 1 - Value'],
            email2: csvRow['E-mail 2 - Value'],
            email3: csvRow['E-mail 3 - Value'],
            phone1: csvRow['Phone 1 - Value'],
            phone2: csvRow['Phone 2 - Value'],
            birthday: csvRow['Birthday'],
            address: Object.keys(address).length > 0 ? address : undefined,
            notes: csvRow['Notes'],
          };
        }).filter(user => user.firstName && user.lastName && user.email); // Only keep valid users

        setUsers(parsedUsers);
        showMessage('success', `Parsed ${parsedUsers.length} users from CSV`);
      },
      error: (error) => {
        showMessage('error', `Error parsing CSV: ${error.message}`);
      },
    });
  }

  async function handleImport() {
    if (users.length === 0) {
      showMessage('error', 'No users to import');
      return;
    }

    setImporting(true);
    setResults(null);

    try {
      const response = await authFetch('/api/users/bulk-import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ users }),
      });

      const data = await response.json();

      if (!response.ok) throw new Error(data.error || 'Failed to import users');

      setResults(data.results);
      showMessage('success', `Import complete! Created ${data.results.created} users`);
    } catch (error: any) {
      showMessage('error', error.message);
    } finally {
      setImporting(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="card">
        <h2 className="text-2xl font-display mb-2">Bulk Import Users</h2>
        <p className="text-text/70 mb-6">Upload a CSV file to import multiple users at once</p>

        {message && (
          <div
            className={`mb-4 p-4 rounded-lg ${
              message.type === 'success'
                ? 'bg-green-100 border border-green-400 text-green-700'
                : 'bg-red-100 border border-red-400 text-red-700'
            }`}
          >
            {message.text}
          </div>
        )}

        <div className="bg-blue-50 border border-blue-200 rounded-lg p-4 mb-6">
          <p className="text-sm text-blue-800 font-ui mb-2">
            <strong>CSV Format Requirements:</strong>
          </p>
          <ul className="text-sm text-blue-800 font-ui list-disc list-inside space-y-1">
            <li>Must include columns: First Name, Last Name, E-mail 1 - Value</li>
            <li>Optional: Middle Name, Nickname, Birthday, Phone, Address, Notes</li>
            <li>No passwords are created. Each person signs in with Google, or signs up with their own password and verifies their email.</li>
            <li>All users will be added to mailing list by default</li>
          </ul>
        </div>

        {/* File Upload */}
        <div className="mb-6">
          <label className="block text-sm font-ui font-semibold mb-2">Upload CSV File</label>
          <input
            type="file"
            accept=".csv"
            onChange={handleFileChange}
            className="input"
          />
        </div>

        {/* Preview */}
        {users.length > 0 && !results && (
          <div className="mb-6">
            <h3 className="font-display text-lg mb-3">Preview ({users.length} users)</h3>
            <div className="bg-gray-50 border border-gray-200 rounded-lg p-4 max-h-96 overflow-y-auto">
              <div className="space-y-2">
                {users.slice(0, 10).map((user, index) => (
                  <div key={index} className="bg-white p-3 rounded border border-gray-200">
                    <p className="font-ui font-semibold">
                      {user.firstName} {user.middleName && `${user.middleName} `}{user.lastName}
                      {user.nickname && ` "${user.nickname}"`}
                    </p>
                    <p className="text-sm text-text/70">{user.email}</p>
                    {user.phone1 && <p className="text-sm text-text/60">📱 {user.phone1}</p>}
                    {user.birthday && <p className="text-sm text-text/60">🎂 {user.birthday}</p>}
                  </div>
                ))}
                {users.length > 10 && (
                  <p className="text-sm text-text/60 text-center pt-2">
                    ...and {users.length - 10} more users
                  </p>
                )}
              </div>
            </div>

            <button
              onClick={handleImport}
              disabled={importing}
              className="btn-primary w-full mt-4"
            >
              {importing ? 'Importing...' : `Import ${users.length} Users`}
            </button>
          </div>
        )}

        {/* Results */}
        {results && (
          <div className="space-y-4">
            <div className="bg-green-50 border border-green-200 rounded-lg p-4">
              <h3 className="font-display text-lg text-green-800 mb-2">Import Results</h3>
              <div className="space-y-2 text-sm font-ui">
                <p><strong>Total:</strong> {results.total}</p>
                <p className="text-green-700"><strong>Created:</strong> {results.created}</p>
                <p className="text-orange-700"><strong>Skipped:</strong> {results.skipped}</p>
              </div>
            </div>

            {results.errors && results.errors.length > 0 && (
              <div className="bg-orange-50 border border-orange-200 rounded-lg p-4">
                <h4 className="font-ui font-semibold text-orange-800 mb-2">Errors/Warnings:</h4>
                <div className="space-y-1 text-sm text-orange-700 max-h-48 overflow-y-auto">
                  {results.errors.map((error: string, index: number) => (
                    <p key={index}>• {error}</p>
                  ))}
                </div>
              </div>
            )}

            <button
              onClick={() => {
                setFile(null);
                setUsers([]);
                setResults(null);
              }}
              className="btn-outline w-full"
            >
              Import Another File
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
