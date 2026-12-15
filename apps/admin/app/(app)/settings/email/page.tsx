'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { api } from '@/lib/api';
import { Badge, Button, Card, PageHeader, Spinner } from '@/components/ui';

interface MailStatus {
  configured: boolean;
  host: string | null;
  port: number | null;
  secure?: boolean;
  user: string | null;
  from: string;
  replyTo?: string | null;
}

interface NotificationSettings {
  recipients: string[];
  notifyAssignedAgent: boolean;
  notifyOnNewLead: boolean;
  notifyOnPayment: boolean;
  notifyOnAutomations: boolean;
  digestEnabled: boolean;
  digestIntervalHours: number;
  lastDigestSentAt: string | null;
}

type Notice = { type: 'success' | 'error' | 'warning'; message: string } | null;

const inputStyle: React.CSSProperties = {
  width: '100%',
  padding: '9px 12px',
  fontSize: 14,
  borderRadius: 8,
  border: '1.5px solid #cbd5e1',
  background: '#fff',
  color: '#0f172a',
};

const labelStyle: React.CSSProperties = {
  display: 'block',
  fontSize: 12.5,
  fontWeight: 700,
  color: '#334155',
  marginBottom: 5,
};

function NoticeBox({ notice }: { notice: Notice }) {
  if (!notice) return null;
  const palette =
    notice.type === 'success'
      ? { bg: '#ecfdf5', border: '#6ee7b7', color: '#065f46' }
      : notice.type === 'warning'
        ? { bg: '#fffbeb', border: '#fcd34d', color: '#92400e' }
        : { bg: '#fef2f2', border: '#fca5a5', color: '#991b1b' };
  return (
    <div
      style={{
        background: palette.bg,
        border: `1px solid ${palette.border}`,
        color: palette.color,
        padding: '10px 14px',
        borderRadius: 8,
        fontSize: 13,
        fontWeight: 600,
        marginBottom: 14,
      }}
    >
      {notice.message}
    </div>
  );
}

function Toggle({
  checked,
  onChange,
  title,
  desc,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  title: string;
  desc: string;
}) {
  return (
    <label
      style={{
        display: 'flex',
        gap: 12,
        alignItems: 'flex-start',
        padding: '12px 14px',
        border: `1.5px solid ${checked ? '#86efac' : '#e2e8f0'}`,
        background: checked ? '#f0fdf4' : '#fff',
        borderRadius: 10,
        cursor: 'pointer',
      }}
    >
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        style={{ marginTop: 3, width: 17, height: 17 }}
      />
      <span>
        <span style={{ display: 'block', fontWeight: 700, fontSize: 14, color: '#0f172a' }}>{title}</span>
        <span style={{ display: 'block', fontSize: 12.5, color: '#64748b', marginTop: 2 }}>{desc}</span>
      </span>
    </label>
  );
}

export default function EmailNotificationSettingsPage() {
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState<MailStatus | null>(null);

  // SMTP form
  const [smtp, setSmtp] = useState({
    host: '',
    port: 587,
    secure: false,
    user: '',
    pass: '',
    from: 'Sunseekers Tours <info@sunseekerstours.com>',
    replyTo: '',
  });
  const [savingSmtp, setSavingSmtp] = useState(false);
  const [smtpNotice, setSmtpNotice] = useState<Notice>(null);

  // Test email
  const [testEmail, setTestEmail] = useState('');
  const [sendingTest, setSendingTest] = useState(false);
  const [testNotice, setTestNotice] = useState<Notice>(null);

  // Notification settings
  const [settings, setSettings] = useState<NotificationSettings>({
    recipients: [],
    notifyAssignedAgent: true,
    notifyOnNewLead: true,
    notifyOnPayment: true,
    notifyOnAutomations: true,
    digestEnabled: true,
    digestIntervalHours: 12,
    lastDigestSentAt: null,
  });
  const [newRecipient, setNewRecipient] = useState('');
  const [savingSettings, setSavingSettings] = useState(false);
  const [settingsNotice, setSettingsNotice] = useState<Notice>(null);
  const [sendingDigest, setSendingDigest] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [st, ns] = await Promise.all([
        api.get<MailStatus>('/mail/status').catch(() => null),
        api.get<NotificationSettings>('/mail/notification-settings').catch(() => null),
      ]);
      if (st) {
        setStatus(st);
        setSmtp((prev) => ({
          ...prev,
          host: st.host || prev.host,
          port: st.port || prev.port,
          secure: Boolean(st.secure),
          user: st.user || prev.user,
          from: st.from || prev.from,
          replyTo: st.replyTo || '',
        }));
      }
      if (ns) setSettings(ns);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function saveSmtp(e: React.FormEvent) {
    e.preventDefault();
    setSavingSmtp(true);
    setSmtpNotice(null);
    try {
      const res = await api.post<{ verified: boolean; verifyError: string | null; status: MailStatus }>(
        '/mail/smtp-config',
        {
          host: smtp.host.trim(),
          port: Number(smtp.port) || 587,
          secure: smtp.secure,
          user: smtp.user.trim(),
          pass: smtp.pass || undefined,
          from: smtp.from,
          replyTo: smtp.replyTo,
        },
      );
      setStatus(res.status);
      setSmtp((p) => ({ ...p, pass: '' }));
      setSmtpNotice(
        res.verified
          ? { type: 'success', message: '✅ SMTP saved and verified — live emails are now active.' }
          : {
              type: 'warning',
              message: `Saved, but the mail server could not be verified: ${res.verifyError || 'unknown error'}. Check host, port, username and password.`,
            },
      );
    } catch (err) {
      setSmtpNotice({ type: 'error', message: err instanceof Error ? err.message : 'Failed to save SMTP settings' });
    } finally {
      setSavingSmtp(false);
    }
  }

  async function sendTest(e: React.FormEvent) {
    e.preventDefault();
    if (!testEmail) return;
    setSendingTest(true);
    setTestNotice(null);
    try {
      const res = await api.post<{ simulated: boolean; message: string }>('/mail/test', { to: testEmail });
      setTestNotice({ type: res.simulated ? 'warning' : 'success', message: res.message });
    } catch (err) {
      setTestNotice({ type: 'error', message: err instanceof Error ? err.message : 'Failed to send test email' });
    } finally {
      setSendingTest(false);
    }
  }

  function addRecipient() {
    const parts = newRecipient
      .split(/[,;\s]+/)
      .map((x) => x.trim().toLowerCase())
      .filter((x) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x));
    if (parts.length === 0) {
      setSettingsNotice({ type: 'error', message: 'Enter a valid email address.' });
      return;
    }
    setSettings((s) => ({ ...s, recipients: Array.from(new Set([...s.recipients, ...parts])) }));
    setNewRecipient('');
    setSettingsNotice(null);
  }

  async function saveSettings() {
    setSavingSettings(true);
    setSettingsNotice(null);
    try {
      const res = await api.post<NotificationSettings>('/mail/notification-settings', {
        recipients: settings.recipients,
        notifyAssignedAgent: settings.notifyAssignedAgent,
        notifyOnNewLead: settings.notifyOnNewLead,
        notifyOnPayment: settings.notifyOnPayment,
        notifyOnAutomations: settings.notifyOnAutomations,
        digestEnabled: settings.digestEnabled,
        digestIntervalHours: Number(settings.digestIntervalHours) || 12,
      });
      setSettings(res);
      setSettingsNotice({ type: 'success', message: '✅ Notification settings saved. Automations will now email these recipients.' });
    } catch (err) {
      setSettingsNotice({ type: 'error', message: err instanceof Error ? err.message : 'Failed to save settings' });
    } finally {
      setSavingSettings(false);
    }
  }

  async function sendDigestNow() {
    setSendingDigest(true);
    setSettingsNotice(null);
    try {
      const res = await api.post<{ sent: boolean; reason?: string; recipients?: string[] }>('/mail/send-digest', {});
      setSettingsNotice(
        res.sent
          ? { type: 'success', message: `📨 Digest sent to ${res.recipients?.join(', ')}` }
          : { type: 'warning', message: res.reason || 'Digest not sent' },
      );
      void load();
    } catch (err) {
      setSettingsNotice({ type: 'error', message: err instanceof Error ? err.message : 'Failed to send digest' });
    } finally {
      setSendingDigest(false);
    }
  }

  return (
    <div>
      <PageHeader
        title="Email Notifications & SMTP"
        subtitle="Connect your mailbox and choose who receives automatic emails for new website leads, payments, and CRM automations."
        action={
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <Link href="/settings">
              <Button variant="secondary">← Settings</Button>
            </Link>
            <Link href="/settings/automations">
              <Button variant="secondary">Automation Rules →</Button>
            </Link>
          </div>
        }
      />

      {loading ? (
        <Spinner />
      ) : (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 440px), 1fr))',
            gap: 20,
            alignItems: 'start',
          }}
        >
          {/* ============ CARD 1: NOTIFICATION RECIPIENTS ============ */}
          <Card>
            <div style={{ padding: 4 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, marginBottom: 14 }}>
                <div>
                  <h3 style={{ margin: 0, fontSize: 17, fontWeight: 800, color: '#0f172a' }}>
                    🔔 Who Receives Notifications
                  </h3>
                  <p style={{ margin: '4px 0 0', fontSize: 13, color: '#64748b' }}>
                    These inboxes get an email every time a client submits a form, plus automation alerts.
                  </p>
                </div>
                <Badge variant={settings.recipients.length > 0 ? 'success' : 'warning'}>
                  {settings.recipients.length} recipient{settings.recipients.length === 1 ? '' : 's'}
                </Badge>
              </div>

              <NoticeBox notice={settingsNotice} />

              <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
                <input
                  type="email"
                  placeholder="e.g. sales@sunseekerstours.com"
                  value={newRecipient}
                  onChange={(e) => setNewRecipient(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      addRecipient();
                    }
                  }}
                  style={{ ...inputStyle, flex: 1 }}
                />
                <Button type="button" onClick={addRecipient}>
                  + Add
                </Button>
              </div>

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 18, minHeight: 34 }}>
                {settings.recipients.length === 0 ? (
                  <span style={{ fontSize: 13, color: '#94a3b8' }}>
                    No recipients yet — add at least one email address.
                  </span>
                ) : (
                  settings.recipients.map((email) => (
                    <span
                      key={email}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 6,
                        background: '#eff6ff',
                        border: '1px solid #bfdbfe',
                        color: '#1d4ed8',
                        padding: '5px 10px',
                        borderRadius: 999,
                        fontSize: 13,
                        fontWeight: 600,
                      }}
                    >
                      {email}
                      <button
                        type="button"
                        onClick={() =>
                          setSettings((s) => ({ ...s, recipients: s.recipients.filter((r) => r !== email) }))
                        }
                        style={{
                          border: 'none',
                          background: 'transparent',
                          color: '#1d4ed8',
                          cursor: 'pointer',
                          fontWeight: 800,
                          fontSize: 14,
                          lineHeight: 1,
                        }}
                        aria-label={`Remove ${email}`}
                      >
                        ×
                      </button>
                    </span>
                  ))
                )}
              </div>

              <h4 style={{ margin: '0 0 10px', fontSize: 13.5, fontWeight: 800, color: '#1e293b' }}>
                What triggers an email
              </h4>
              <div style={{ display: 'grid', gap: 10, marginBottom: 18 }}>
                <Toggle
                  checked={settings.notifyOnNewLead}
                  onChange={(v) => setSettings((s) => ({ ...s, notifyOnNewLead: v }))}
                  title="New client form submission (instant)"
                  desc="WordPress forms, WP Travel Engine enquiries, Fugu landing page & website inquiries."
                />
                <Toggle
                  checked={settings.notifyAssignedAgent}
                  onChange={(v) => setSettings((s) => ({ ...s, notifyAssignedAgent: v }))}
                  title="Also email the assigned sales rep"
                  desc="The auto-assigned staff member is copied on their own new leads and follow-up reminders."
                />
                <Toggle
                  checked={settings.notifyOnPayment}
                  onChange={(v) => setSettings((s) => ({ ...s, notifyOnPayment: v }))}
                  title="Payment confirmed"
                  desc="Every time a payment is recorded with receipt number and amount."
                />
                <Toggle
                  checked={settings.notifyOnAutomations}
                  onChange={(v) => setSettings((s) => ({ ...s, notifyOnAutomations: v }))}
                  title="Automation alerts"
                  desc="Overdue invoices and leads not contacted within the follow-up window (hourly sweep)."
                />
              </div>

              <h4 style={{ margin: '0 0 10px', fontSize: 13.5, fontWeight: 800, color: '#1e293b' }}>
                Scheduled summary digest
              </h4>
              <Toggle
                checked={settings.digestEnabled}
                onChange={(v) => setSettings((s) => ({ ...s, digestEnabled: v }))}
                title="Send a recurring activity digest"
                desc="New leads, uncontacted leads, overdue tasks & invoices, and upcoming fleet departures."
              />
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, margin: '12px 0 6px', flexWrap: 'wrap' }}>
                <label style={{ ...labelStyle, margin: 0 }}>Send every</label>
                <select
                  value={settings.digestIntervalHours}
                  onChange={(e) => setSettings((s) => ({ ...s, digestIntervalHours: Number(e.target.value) }))}
                  style={{ ...inputStyle, width: 'auto' }}
                  disabled={!settings.digestEnabled}
                >
                  <option value={4}>4 hours</option>
                  <option value={6}>6 hours</option>
                  <option value={12}>12 hours (twice daily)</option>
                  <option value={24}>24 hours (daily)</option>
                  <option value={72}>3 days</option>
                  <option value={168}>7 days (weekly)</option>
                </select>
              </div>
              <p style={{ fontSize: 12, color: '#64748b', margin: '0 0 18px' }}>
                Last digest sent:{' '}
                {settings.lastDigestSentAt ? new Date(settings.lastDigestSentAt).toLocaleString() : 'never'}
              </p>

              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                <Button type="button" onClick={saveSettings} disabled={savingSettings}>
                  {savingSettings ? 'Saving…' : '💾 Save Notification Settings'}
                </Button>
                <Button type="button" variant="secondary" onClick={sendDigestNow} disabled={sendingDigest}>
                  {sendingDigest ? 'Sending…' : '📨 Send Digest Now'}
                </Button>
              </div>
            </div>
          </Card>

          {/* ============ CARD 2: SMTP SERVER ============ */}
          <Card>
            <div style={{ padding: 4 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, marginBottom: 14 }}>
                <div>
                  <h3 style={{ margin: 0, fontSize: 17, fontWeight: 800, color: '#0f172a' }}>
                    ✉️ Outgoing Mail Server (SMTP)
                  </h3>
                  <p style={{ margin: '4px 0 0', fontSize: 13, color: '#64748b' }}>
                    Required to deliver real emails. Use your Gmail/Workspace App Password or hosting mailbox.
                  </p>
                </div>
                <Badge variant={status?.configured ? 'success' : 'warning'}>
                  {status?.configured ? 'Connected' : 'Not connected'}
                </Badge>
              </div>

              <NoticeBox notice={smtpNotice} />

              <form onSubmit={saveSmtp} style={{ display: 'grid', gap: 12 }}>
                <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: 10 }}>
                  <div>
                    <label style={labelStyle}>SMTP Host *</label>
                    <input
                      required
                      style={inputStyle}
                      placeholder="smtp.gmail.com"
                      value={smtp.host}
                      onChange={(e) => setSmtp({ ...smtp, host: e.target.value })}
                    />
                  </div>
                  <div>
                    <label style={labelStyle}>Port</label>
                    <select
                      style={inputStyle}
                      value={smtp.port}
                      onChange={(e) => {
                        const port = Number(e.target.value);
                        setSmtp({ ...smtp, port, secure: port === 465 });
                      }}
                    >
                      <option value={587}>587 (TLS)</option>
                      <option value={465}>465 (SSL)</option>
                      <option value={25}>25</option>
                      <option value={2525}>2525</option>
                    </select>
                  </div>
                </div>

                <div>
                  <label style={labelStyle}>Username / Mailbox *</label>
                  <input
                    required
                    style={inputStyle}
                    placeholder="info@sunseekerstours.com"
                    value={smtp.user}
                    onChange={(e) => setSmtp({ ...smtp, user: e.target.value })}
                  />
                </div>

                <div>
                  <label style={labelStyle}>
                    Password / App Password {status?.configured ? '(leave blank to keep current)' : '*'}
                  </label>
                  <input
                    type="password"
                    style={inputStyle}
                    placeholder={status?.configured ? '••••••••••••' : '16-character Gmail App Password'}
                    value={smtp.pass}
                    required={!status?.configured}
                    onChange={(e) => setSmtp({ ...smtp, pass: e.target.value })}
                    autoComplete="new-password"
                  />
                </div>

                <div>
                  <label style={labelStyle}>Sender Name &amp; Address (From)</label>
                  <input
                    style={inputStyle}
                    value={smtp.from}
                    onChange={(e) => setSmtp({ ...smtp, from: e.target.value })}
                  />
                </div>

                <div>
                  <label style={labelStyle}>Reply-To (optional)</label>
                  <input
                    style={inputStyle}
                    placeholder="sales@sunseekerstours.com"
                    value={smtp.replyTo}
                    onChange={(e) => setSmtp({ ...smtp, replyTo: e.target.value })}
                  />
                </div>

                <div>
                  <Button type="submit" disabled={savingSmtp}>
                    {savingSmtp ? 'Saving & verifying…' : '🔌 Save & Verify SMTP'}
                  </Button>
                </div>
              </form>

              <div style={{ borderTop: '1px solid #e2e8f0', marginTop: 20, paddingTop: 16 }}>
                <h4 style={{ margin: '0 0 8px', fontSize: 13.5, fontWeight: 800, color: '#1e293b' }}>
                  Send a test email
                </h4>
                <NoticeBox notice={testNotice} />
                <form onSubmit={sendTest} style={{ display: 'flex', gap: 8 }}>
                  <input
                    type="email"
                    required
                    placeholder="you@example.com"
                    value={testEmail}
                    onChange={(e) => setTestEmail(e.target.value)}
                    style={{ ...inputStyle, flex: 1 }}
                  />
                  <Button type="submit" variant="secondary" disabled={sendingTest || !testEmail}>
                    {sendingTest ? 'Sending…' : 'Send Test'}
                  </Button>
                </form>
              </div>

              <div
                style={{
                  marginTop: 18,
                  padding: 12,
                  background: '#f8fafc',
                  border: '1px solid #e2e8f0',
                  borderRadius: 8,
                  fontSize: 12.5,
                  color: '#475569',
                  lineHeight: 1.55,
                }}
              >
                <strong>Gmail / Google Workspace:</strong> host <code>smtp.gmail.com</code>, port 587, your full
                email as username, and an <strong>App Password</strong> (Google Account → Security → 2-Step
                Verification → App passwords).
                <br />
                <strong>cPanel / hosting webmail:</strong> host <code>mail.sunseekerstours.com</code>, port 465 (SSL),
                mailbox password.
              </div>
            </div>
          </Card>
        </div>
      )}
    </div>
  );
}
