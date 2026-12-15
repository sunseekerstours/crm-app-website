'use client';

import { useState } from 'react';
import { api } from '@/lib/api';
import { Button } from '@/components/ui';

type FieldKey =
  | ''
  | 'firstName'
  | 'lastName'
  | 'fullName'
  | 'email'
  | 'phone'
  | 'whatsapp'
  | 'country'
  | 'address'
  | 'status'
  | 'tags'
  | 'notes';

const CRM_FIELDS: { value: FieldKey; label: string }[] = [
  { value: '', label: '— Ignore Column —' },
  { value: 'firstName', label: 'First Name' },
  { value: 'lastName', label: 'Last Name' },
  { value: 'fullName', label: 'Full Name (Auto-Split)' },
  { value: 'email', label: 'Email Address' },
  { value: 'phone', label: 'Phone Number' },
  { value: 'whatsapp', label: 'WhatsApp Number' },
  { value: 'country', label: 'Country' },
  { value: 'address', label: 'Address / City' },
  { value: 'status', label: 'Status (ACTIVE / INACTIVE)' },
  { value: 'tags', label: 'Tags (Comma-separated)' },
  { value: 'notes', label: 'Notes / Comments' },
];

function detectDelimiter(headerLine: string): string {
  const commas = (headerLine.match(/,/g) || []).length;
  const semis = (headerLine.match(/;/g) || []).length;
  const tabs = (headerLine.match(/\t/g) || []).length;
  if (tabs > commas && tabs >= semis) return '\t';
  if (semis > commas) return ';';
  return ',';
}

function parseCsvText(rawText: string): { headers: string[]; rows: string[][] } {
  const text = rawText.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const firstNewline = text.indexOf('\n');
  const firstLine = firstNewline >= 0 ? text.slice(0, firstNewline) : text;
  const delimiter = detectDelimiter(firstLine);

  const allRows: string[][] = [];
  let currentRow: string[] = [];
  let currentCell = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          currentCell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        currentCell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      currentRow.push(currentCell.trim());
      currentCell = '';
    } else if (ch === '\n') {
      currentRow.push(currentCell.trim());
      if (currentRow.some((c) => c !== '')) {
        allRows.push(currentRow);
      }
      currentRow = [];
      currentCell = '';
    } else {
      currentCell += ch;
    }
  }

  if (currentCell !== '' || currentRow.length > 0) {
    currentRow.push(currentCell.trim());
    if (currentRow.some((c) => c !== '')) {
      allRows.push(currentRow);
    }
  }

  if (allRows.length === 0) return { headers: [], rows: [] };
  return { headers: allRows[0], rows: allRows.slice(1) };
}

function guessField(header: string): FieldKey {
  const h = header.trim().toLowerCase().replace(/[\s_-]+/g, '');
  if (['firstname', 'fname', 'givenname', 'first'].includes(h)) return 'firstName';
  if (['lastname', 'lname', 'surname', 'familyname', 'last'].includes(h)) return 'lastName';
  if (['fullname', 'name', 'customername', 'clientname', 'contactname', 'company'].includes(h)) {
    return 'fullName';
  }
  if (h.includes('email') || h === 'mail') return 'email';
  if (h.includes('whatsapp') || h === 'wa') return 'whatsapp';
  if (['phone', 'mobtel', 'mobile', 'tel', 'telephone', 'worktel', 'phonenumber', 'contact'].includes(h)) {
    return 'phone';
  }
  if (h.includes('country') || h === 'nation' || h === 'nationality') return 'country';
  if (h.includes('address') || h === 'addr1' || h === 'city' || h === 'location') return 'address';
  if (h === 'status') return 'status';
  if (h.includes('tag') || h === 'segment' || h === 'group') return 'tags';
  if (h.includes('note') || h.includes('comment') || h.includes('remark') || h.includes('message')) {
    return 'notes';
  }
  return '';
}

interface ImportSummary {
  success: boolean;
  totalRows: number;
  created: number;
  updated: number;
  skipped: number;
  leadsCreated: number;
  errors: string[];
}

export function CustomerCsvImportModal({
  open,
  onClose,
  onImported,
}: {
  open: boolean;
  onClose: () => void;
  onImported: () => void;
}) {
  const [fileName, setFileName] = useState('');
  const [headers, setHeaders] = useState<string[]>([]);
  const [rows, setRows] = useState<string[][]>([]);
  const [mapping, setMapping] = useState<FieldKey[]>([]);
  const [defaultTags, setDefaultTags] = useState('CSV_IMPORT');
  const [duplicateMode, setDuplicateMode] = useState<'MERGE' | 'SKIP'>('MERGE');
  const [alsoCreateLeads, setAlsoCreateLeads] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [summary, setSummary] = useState<ImportSummary | null>(null);

  if (!open) return null;

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setFileName(file.name);
    setError(null);
    setSummary(null);

    const reader = new FileReader();
    reader.onload = (ev) => {
      const content = String(ev.target?.result || '');
      const parsed = parseCsvText(content);
      if (parsed.headers.length === 0 || parsed.rows.length === 0) {
        setError('This CSV file appears empty or has no data rows beneath the header.');
        setHeaders([]);
        setRows([]);
        return;
      }
      setHeaders(parsed.headers);
      setRows(parsed.rows);
      setMapping(parsed.headers.map(guessField));
    };
    reader.onerror = () => setError('Could not read the selected CSV file.');
    reader.readAsText(file);
  };

  const downloadTemplate = () => {
    const sample =
      'First Name,Last Name,Email,Phone,Country,Tags,Notes\n' +
      'Ama,Mensah,ama.mensah@example.com,+233244000111,Ghana,"VIP, December Tour",Interested in group tour\n' +
      'John,Doe,john.doe@example.com,+12025550143,USA,Diaspora,Imported from Jetpack CRM\n';
    const blob = new Blob([sample], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'sunseekers-customers-import-template.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImport = async () => {
    if (rows.length === 0) return;
    const hasMappedField = mapping.some((m) => m !== '');
    if (!hasMappedField) {
      setError('Please map at least one CSV column (e.g. Name, Email, or Phone).');
      return;
    }

    setImporting(true);
    setError(null);
    try {
      const mappedRows = rows.map((row) => {
        const obj: Record<string, string> = {};
        mapping.forEach((fieldKey, idx) => {
          if (!fieldKey) return;
          const cell = (row[idx] || '').trim();
          if (!cell) return;
          obj[fieldKey] = obj[fieldKey] ? `${obj[fieldKey]} ${cell}` : cell;
        });
        return obj;
      });

      const parsedDefaultTags = defaultTags
        .split(/[,|;]/)
        .map((t) => t.trim())
        .filter(Boolean);

      const res = await api.post<ImportSummary>('/customers/import', {
        rows: mappedRows,
        defaultTags: parsedDefaultTags,
        duplicateMode,
        alsoCreateLeads,
      });

      setSummary(res);
      onImported();
    } catch (err: any) {
      setError(err instanceof Error ? err.message : 'Failed to import CSV records.');
    } finally {
      setImporting(false);
    }
  };

  const resetAndClose = () => {
    setFileName('');
    setHeaders([]);
    setRows([]);
    setMapping([]);
    setError(null);
    setSummary(null);
    onClose();
  };

  return (
    <div
      className="modal-overlay"
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(15, 23, 42, 0.65)',
        zIndex: 1200,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
      }}
      onClick={resetAndClose}
    >
      <div
        className="modal-content"
        style={{
          background: '#ffffff',
          borderRadius: 14,
          width: '100%',
          maxWidth: 780,
          maxHeight: '90vh',
          overflowY: 'auto',
          padding: 24,
          boxShadow: '0 24px 60px rgba(0, 0, 0, 0.25)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          style={{
            display: 'flex',
            alignItems: 'flex-start',
            justifyContent: 'space-between',
            gap: 12,
            borderBottom: '1px solid #e2e8f0',
            paddingBottom: 14,
            marginBottom: 18,
          }}
        >
          <div>
            <h3 style={{ margin: 0, fontSize: 19, fontWeight: 800, color: '#0f172a' }}>
              📥 CSV Customer &amp; Contact Importer
            </h3>
            <p style={{ margin: '4px 0 0', fontSize: 13, color: '#64748b' }}>
              Upload any CSV export (Jetpack CRM, Excel, Google Contacts) — columns are auto-mapped and duplicates merged safely.
            </p>
          </div>
          <button
            type="button"
            onClick={resetAndClose}
            style={{
              background: '#f1f5f9',
              border: 'none',
              borderRadius: 8,
              width: 32,
              height: 32,
              cursor: 'pointer',
              fontSize: 16,
              fontWeight: 700,
              color: '#475569',
            }}
          >
            ✕
          </button>
        </div>

        {/* File Picker + Template Download */}
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            padding: 16,
            background: '#f8fafc',
            border: '1.5px dashed #cbd5e1',
            borderRadius: 10,
            marginBottom: 16,
          }}
        >
          <div>
            <input
              type="file"
              accept=".csv,text/csv"
              onChange={handleFileChange}
              style={{ fontSize: 13 }}
            />
            {fileName && (
              <div style={{ marginTop: 6, fontSize: 12.5, color: '#047857', fontWeight: 600 }}>
                Loaded <strong>{fileName}</strong> ({rows.length.toLocaleString()} contact rows detected)
              </div>
            )}
          </div>
          <Button type="button" variant="secondary" onClick={downloadTemplate}>
            ⬇ Sample CSV Template
          </Button>
        </div>

        {error && (
          <div
            style={{
              background: '#fef2f2',
              border: '1px solid #fca5a5',
              color: '#991b1b',
              padding: '10px 14px',
              borderRadius: 8,
              fontSize: 13,
              marginBottom: 14,
            }}
          >
            {error}
          </div>
        )}

        {summary && (
          <div
            style={{
              background: '#ecfdf5',
              border: '1px solid #6ee7b7',
              color: '#065f46',
              padding: 16,
              borderRadius: 10,
              marginBottom: 16,
            }}
          >
            <div style={{ fontWeight: 800, fontSize: 15, marginBottom: 8 }}>
              ✅ Import Completed ({summary.totalRows.toLocaleString()} rows processed)
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, fontSize: 13.5 }}>
              <span>
                <strong>{summary.created}</strong> New Customers Created
              </span>
              <span>
                <strong>{summary.updated}</strong> Existing Merged/Updated
              </span>
              <span>
                <strong>{summary.skipped}</strong> Skipped
              </span>
              {summary.leadsCreated > 0 && (
                <span>
                  <strong>{summary.leadsCreated}</strong> Pipeline Leads Created
                </span>
              )}
            </div>
            {summary.errors?.length > 0 && (
              <div style={{ marginTop: 8, fontSize: 12, color: '#991b1b' }}>
                Warnings: {summary.errors.slice(0, 3).join(' | ')}
              </div>
            )}
          </div>
        )}

        {/* Column Mapping & Preview */}
        {headers.length > 0 && !summary && (
          <>
            <div style={{ marginBottom: 16 }}>
              <h4 style={{ margin: '0 0 8px', fontSize: 13.5, fontWeight: 700, color: '#1e293b' }}>
                1. Verify Column Mapping
              </h4>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
                  gap: 10,
                }}
              >
                {headers.map((col, idx) => (
                  <div
                    key={`${col}-${idx}`}
                    style={{
                      background: '#f8fafc',
                      border: '1px solid #e2e8f0',
                      borderRadius: 8,
                      padding: '8px 10px',
                    }}
                  >
                    <div
                      style={{
                        fontSize: 11.5,
                        fontWeight: 700,
                        color: '#475569',
                        marginBottom: 4,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                      title={col}
                    >
                      CSV: {col || `Column ${idx + 1}`}
                    </div>
                    <select
                      className="input"
                      value={mapping[idx] || ''}
                      onChange={(e) => {
                        const next = [...mapping];
                        next[idx] = e.target.value as FieldKey;
                        setMapping(next);
                      }}
                      style={{ width: '100%', padding: '6px 8px', fontSize: 12.5 }}
                    >
                      {CRM_FIELDS.map((f) => (
                        <option key={f.value} value={f.value}>
                          {f.label}
                        </option>
                      ))}
                    </select>
                  </div>
                ))}
              </div>
            </div>

            {/* Import Options */}
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
                gap: 12,
                marginBottom: 16,
              }}
            >
              <div>
                <label
                  style={{ display: 'block', fontSize: 12, fontWeight: 700, color: '#334155', marginBottom: 4 }}
                >
                  Apply Tags to All Imported Contacts
                </label>
                <input
                  type="text"
                  className="input"
                  value={defaultTags}
                  onChange={(e) => setDefaultTags(e.target.value)}
                  placeholder="e.g. CSV_IMPORT, Jetpack Export"
                  style={{ width: '100%', padding: '8px 10px', fontSize: 13 }}
                />
              </div>

              <div>
                <label
                  style={{ display: 'block', fontSize: 12, fontWeight: 700, color: '#334155', marginBottom: 4 }}
                >
                  If Email or Phone Already Exists
                </label>
                <select
                  className="input"
                  value={duplicateMode}
                  onChange={(e) => setDuplicateMode(e.target.value as 'MERGE' | 'SKIP')}
                  style={{ width: '100%', padding: '8px 10px', fontSize: 13 }}
                >
                  <option value="MERGE">Merge tags &amp; fill missing fields</option>
                  <option value="SKIP">Skip duplicate rows</option>
                </select>
              </div>
            </div>

            <label
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                fontSize: 13,
                color: '#334155',
                marginBottom: 16,
                cursor: 'pointer',
              }}
            >
              <input
                type="checkbox"
                checked={alsoCreateLeads}
                onChange={(e) => setAlsoCreateLeads(e.target.checked)}
              />
              <span>Also add imported contacts as open <strong>NEW Leads</strong> in the Sales Pipeline</span>
            </label>

            {/* Preview Table */}
            <div style={{ marginBottom: 18 }}>
              <h4 style={{ margin: '0 0 6px', fontSize: 13, fontWeight: 700, color: '#475569' }}>
                Preview (First {Math.min(4, rows.length)} of {rows.length.toLocaleString()} rows)
              </h4>
              <div style={{ overflowX: 'auto', border: '1px solid #e2e8f0', borderRadius: 8 }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                  <thead>
                    <tr style={{ background: '#f1f5f9', textAlign: 'left' }}>
                      {headers.slice(0, 6).map((h, idx) => (
                        <th key={idx} style={{ padding: '7px 10px', borderBottom: '1px solid #e2e8f0' }}>
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.slice(0, 4).map((r, rIdx) => (
                      <tr key={rIdx}>
                        {headers.slice(0, 6).map((_, cIdx) => (
                          <td
                            key={cIdx}
                            style={{
                              padding: '6px 10px',
                              borderBottom: '1px solid #f1f5f9',
                              color: '#334155',
                              maxWidth: 160,
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {r[cIdx] || '—'}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </>
        )}

        {/* Actions */}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
          <Button type="button" variant="secondary" onClick={resetAndClose}>
            {summary ? 'Done' : 'Cancel'}
          </Button>
          {!summary && rows.length > 0 && (
            <Button type="button" onClick={handleImport} disabled={importing}>
              {importing
                ? `Importing ${rows.length.toLocaleString()} Contacts...`
                : `Import ${rows.length.toLocaleString()} Contacts Now`}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
