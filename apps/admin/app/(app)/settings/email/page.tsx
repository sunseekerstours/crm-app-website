'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { api } from '@/lib/api';
import { Badge, Button, Card, PageHeader, Spinner } from '@/components/ui';

interface MailStatus {
  configured: boolean;
  smtpConfigured?: boolean;
  deliveryMode?: 'AUTO' | 'WP_RELAY' | 'SMTP';
  effectiveMode?: 'WP_RELAY' | 'SMTP' | 'SIMULATED';
  wpRelayEnabled?: boolean;
  wpRelayUrl?: string;
  wpRelaySecretSet?: boolean;
  wpRelayProbe?: {
    reachable: boolean;
    version?: string;
    adminEmail?: string;
    recentError?: string | null;
    error?: string;
  } | null;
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

  // Delivery mode / WordPress Mail Relay
  const [deliveryMode, setDeliveryMode] = useState<'AUTO' | 'WP_RELAY' | 'SMTP'>('AUTO');
  const [wpRelayUrl, setWpRelayUrl] = useState(
    'https://sunseekerstours.com/wp-json/sunseekers-crm/v1/send-mail',
  );
  const [savingRelay, setSavingRelay] = useState(false);
  const [relayNotice, setRelayNotice] = useState<Notice>(null);

  // Optional SMTP form
  const [smtp, setSmtp] = useState({
    host: '',
    port: 587,
    secure: false,
    user: '',
    pass: '',
    from: 'Sunseekers Tours <noreply@sunseekerstours.com>',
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

  const load = useCallback(async (probe = true) => {
    setLoading(true);
    try {
      const [st, ns] = await Promise.all([
        api.get<MailStatus>(`/mail/status${probe ? '?probe=1' : ''}`).catch(() => null),
        api.get<NotificationSettings>('/mail/notification-settings').catch(() => null),
      ]);
      if (st) {
        setStatus(st);
        if (st.deliveryMode) setDeliveryMode(st.deliveryMode);
        if (st.wpRelayUrl) setWpRelayUrl(st.wpRelayUrl);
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
    void load(true);
  }, [load]);

  async function saveRelay(e: React.FormEvent) {
    e.preventDefault();
    setSavingRelay(true);
    setRelayNotice(null);
    try {
      const res = await api.post<MailStatus>('/mail/relay-config', {
        deliveryMode,
        wpRelayUrl: wpRelayUrl.trim(),
        wpRelayEnabled: true,
      });
      setStatus(res);
      const probe = res.wpRelayProbe;
      if (probe?.reachable) {
        setRelayNotice({
          type: 'success',
          message: `✅ Connected to WordPress Built-In Mailer (Plugin v${probe.version || '1.1.0'}) — no SMTP password needed!`,
        });
      } else {
        setRelayNotice({
          type: 'warning',
          message: `Saved! Note: ${probe?.error || 'WordPress relay endpoint not reachable yet.'}`,
        });
      }
    } catch (err) {
      setRelayNotice({ type: 'error', message: err instanceof Error ? err.message : 'Failed to save relay settings' });
    } finally {
      setSavingRelay(false);
    }
  }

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
          ? { type: 'success', message: '✅ Custom SMTP saved and verified.' }
          : {
              type: 'warning',
              message: `Saved, but SMTP server verification failed: ${res.verifyError || 'unknown error'}.`,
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
    const target = testEmail.trim();
    if (!target) return;
    setSendingTest(true);
    setTestNotice(null);
    try {
      const res = await api.post<{ success?: boolean; simulated: boolean; message: string }>('/mail/test', {
        to: target,
      });
      setTestNotice({
        type: res.success === false ? 'error' : res.simulated ? 'warning' : 'success',
        message: res.message,
      });
    } catch (err) {
      setTestNotice({ type: 'error', message: err instanceof Error ? err.message : 'Failed to send test email' });
    } finally {
      setSendingTest(false);
    }
  }

  async function persistSettings(
    next: NotificationSettings,
    successMessage = '✅ Notification settings saved.',
    previous?: NotificationSettings,
  ) {
    setSavingSettings(true);
    try {
      const saved = await api.post<NotificationSettings>('/mail/notification-settings', {
        recipients: next.recipients,
        notifyAssignedAgent: next.notifyAssignedAgent,
        notifyOnNewLead: next.notifyOnNewLead,
        notifyOnPayment: next.notifyOnPayment,
        notifyOnAutomations: next.notifyOnAutomations,
        digestEnabled: next.digestEnabled,
        digestIntervalHours: Number(next.digestIntervalHours) || 12,
      });
      setSettings(saved);
      setSettingsNotice({ type: 'success', message: successMessage });
    } catch (err) {
      if (previous) setSettings(previous);
      setSettingsNotice({
        type: 'error',
        message: err instanceof Error ? err.message : 'Failed to save notification settings',
      });
    } finally {
      setSavingSettings(false);
    }
  }

  function parseEmails(raw: string): { valid: string[]; invalid: string[] } {
    const tokens = raw
      .split(/[,;\s\n]+/)
      .map((x) => x.trim().toLowerCase())
      .filter(Boolean);
    const valid: string[] = [];
    const invalid: string[] = [];
    for (const t of tokens) {
      if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(t)) valid.push(t);
      else invalid.push(t);
    }
    return { valid, invalid };
  }

  async function addRecipient() {
    const { valid, invalid } = parseEmails(newRecipient);
    if (valid.length === 0) {
      setSettingsNotice({
        type: 'error',
        message: invalid.length
          ? `Invalid email format: ${invalid.join(', ')}`
          : 'Enter a valid email address.',
      });
      return;
    }
    const prev = settings;
    const mergedRecipients = Array.from(new Set([...settings.recipients, ...valid]));
    const next: NotificationSettings = { ...settings, recipients: mergedRecipients };
    setSettings(next);
    setNewRecipient('');
    if (!testEmail.trim() && valid[0]) {
      setTestEmail(valid[0]);
    }
    setSettingsNotice(null);
    const extraNote = invalid.length ? ` (Skipped invalid: ${invalid.join(', ')})` : '';
    await persistSettings(
      next,
      `✅ Added & saved ${valid.join(', ')}.${extraNote}`,
      prev,
    );
  }

  async function removeRecipient(email: string) {
    const prev = settings;
    const next: NotificationSettings = {
      ...settings,
      recipients: settings.recipients.filter((r) => r !== email),
    };
    setSettings(next);
    await persistSettings(next, `✅ Removed ${email} and saved.`, prev);
  }

  function updateToggle(patch: Partial<NotificationSettings>) {
    const prev = settings;
    const next: NotificationSettings = { ...settings, ...patch };
    setSettings(next);
    void persistSettings(next, '✅ Notification preferences saved.', prev);
  }

  async function saveSettings() {
    let next = settings;
    const prev = settings;
    if (newRecipient.trim()) {
      const { valid, invalid } = parseEmails(newRecipient);
      if (invalid.length > 0 && valid.length === 0) {
        setSettingsNotice({
          type: 'error',
          message: `Invalid recipient email: ${invalid.join(', ')}`,
        });
        return;
      }
      if (valid.length > 0) {
        next = { ...settings, recipients: Array.from(new Set([...settings.recipients, ...valid])) };
        setSettings(next);
        setNewRecipient('');
        if (!testEmail.trim()) setTestEmail(valid[0]);
      }
    }
    setSettingsNotice(null);
    await persistSettings(
      next,
      '✅ Notification settings saved. Automations will email these recipients.',
      prev,
    );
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
      void load(false);
    } catch (err) {
      setSettingsNotice({ type: 'error', message: err instanceof Error ? err.message : 'Failed to send digest' });
    } finally {
      setSendingDigest(false);
    }
  }

  const relayReady = Boolean(status?.wpRelayProbe?.reachable);

  return (
    <div>
      <PageHeader
        title="Email Notifications & Delivery"
        subtitle="Use your WordPress built-in mailer (no SMTP password needed) and choose who receives CRM alerts."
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
                    These inboxes receive an email every time a client submits a form, plus CRM automation updates.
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
                <Button type="button" onClick={() => void addRecipient()} disabled={savingSettings}>
                  {savingSettings ? 'Saving…' : '+ Add & Save'}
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
                        onClick={() => void removeRecipient(email)}
                        disabled={savingSettings}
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
                  onChange={(v) => updateToggle({ notifyOnNewLead: v })}
                  title="New client form submission (instant)"
                  desc="WordPress forms, WP Travel Engine enquiries, Fugu landing page & website inquiries."
                />
                <Toggle
                  checked={settings.notifyAssignedAgent}
                  onChange={(v) => updateToggle({ notifyAssignedAgent: v })}
                  title="Also email the assigned sales rep"
                  desc="The auto-assigned staff member is copied on their own new leads and follow-up reminders."
                />
                <Toggle
                  checked={settings.notifyOnPayment}
                  onChange={(v) => updateToggle({ notifyOnPayment: v })}
                  title="Payment confirmed"
                  desc="Every time a payment is recorded with receipt number and amount."
                />
                <Toggle
                  checked={settings.notifyOnAutomations}
                  onChange={(v) => updateToggle({ notifyOnAutomations: v })}
                  title="Automation alerts"
                  desc="Overdue invoices and leads not contacted within the follow-up window (hourly sweep)."
                />
              </div>

              <h4 style={{ margin: '0 0 10px', fontSize: 13.5, fontWeight: 800, color: '#1e293b' }}>
                Scheduled summary digest
              </h4>
              <Toggle
                checked={settings.digestEnabled}
                onChange={(v) => updateToggle({ digestEnabled: v })}
                title="Send a recurring activity digest"
                desc="New leads, uncontacted leads, overdue tasks & invoices, and upcoming fleet departures."
              />
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, margin: '12px 0 6px', flexWrap: 'wrap' }}>
                <label style={{ ...labelStyle, margin: 0 }}>Send every</label>
                <select
                  value={settings.digestIntervalHours}
                  onChange={(e) => updateToggle({ digestIntervalHours: Number(e.target.value) })}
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

          {/* ============ CARD 2: WORDPRESS BUILT-IN MAILER (NO SMTP NEEDED) ============ */}
          <Card>
            <div style={{ padding: 4 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, marginBottom: 14 }}>
                <div>
                  <h3 style={{ margin: 0, fontSize: 17, fontWeight: 800, color: '#0f172a' }}>
                    🌐 WordPress Built-In Mailer (Zero SMTP)
                  </h3>
                  <p style={{ margin: '4px 0 0', fontSize: 13, color: '#64748b' }}>
                    Just like Jetpack CRM, this sends emails straight through{' '}
                    <strong>sunseekerstours.com</strong> using WordPress — no Gmail App Password or SMTP setup required.
                  </p>
                </div>
                <Badge variant={relayReady || status?.smtpConfigured ? 'success' : 'warning'}>
                  {relayReady
                    ? 'WP Mailer Ready'
                    : status?.smtpConfigured
                      ? 'SMTP Active'
                      : 'Needs Plugin v1.1'}
                </Badge>
              </div>

              <NoticeBox notice={relayNotice} />

              <div
                style={{
                  background: relayReady ? '#ecfdf5' : '#fffbeb',
                  border: `1px solid ${relayReady ? '#6ee7b7' : '#fcd34d'}`,
                  borderRadius: 10,
                  padding: '12px 14px',
                  fontSize: 13,
                  color: relayReady ? '#065f46' : '#92400e',
                  marginBottom: 16,
                  lineHeight: 1.5,
                }}
              >
                {relayReady ? (
                  <>
                    ✅ <strong>WordPress Mail Relay v{status?.wpRelayProbe?.version || '1.1.0'} is active</strong> on{' '}
                    <code>sunseekerstours.com</code>.
                    {status?.wpRelayProbe?.version === '1.1.0' ? (
                      <div style={{ marginTop: 4, fontSize: 12 }}>
                        Tip: Update to <code>sunseekers-crm-bridge.zip</code> <strong>v1.2.0</strong> for improved Gmail
                        sender alignment and error diagnostics.
                      </div>
                    ) : (
                      <> All CRM notifications will send automatically through WordPress!</>
                    )}
                    {status?.wpRelayProbe?.recentError ? (
                      <div style={{ marginTop: 4, fontSize: 12, color: '#991b1b' }}>
                        Last WordPress mail warning: {status.wpRelayProbe.recentError}
                      </div>
                    ) : null}
                  </>
                ) : (
                  <>
                    <strong>One-step activation:</strong> Upload the updated{' '}
                    <code>sunseekers-crm-bridge.zip</code> (v1.2.0) in WordPress →{' '}
                    <strong>Plugins → Add New → Upload Plugin → Replace current with uploaded</strong>. No passwords needed!
                    {status?.wpRelayProbe?.error ? (
                      <div style={{ marginTop: 4, fontSize: 12, opacity: 0.85 }}>
                        Status: {status.wpRelayProbe.error}
                      </div>
                    ) : null}
                  </>
                )}
              </div>

              <form onSubmit={saveRelay} style={{ display: 'grid', gap: 12, marginBottom: 18 }}>
                <div>
                  <label style={labelStyle}>Delivery Method</label>
                  <select
                    style={inputStyle}
                    value={deliveryMode}
                    onChange={(e) => setDeliveryMode(e.target.value as 'AUTO' | 'WP_RELAY' | 'SMTP')}
                  >
                    <option value="AUTO">Automatic (Use WordPress Mailer unless SMTP is configured)</option>
                    <option value="WP_RELAY">WordPress Built-In Mailer Only (Recommended — Zero Setup)</option>
                    <option value="SMTP">Custom SMTP Server Only</option>
                  </select>
                </div>

                <div>
                  <label style={labelStyle}>WordPress Mail Relay Endpoint</label>
                  <input
                    type="url"
                    style={inputStyle}
                    value={wpRelayUrl}
                    onChange={(e) => setWpRelayUrl(e.target.value)}
                    required
                  />
                </div>

                <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                  <Button type="submit" disabled={savingRelay}>
                    {savingRelay ? 'Checking WordPress…' : '🔄 Save & Check WordPress Mailer'}
                  </Button>
                </div>
              </form>

              {/* Test Email */}
              <div style={{ borderTop: '1px solid #e2e8f0', paddingTop: 16, marginBottom: 18 }}>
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

              {/* Optional / Advanced Custom SMTP */}
              <details
                style={{
                  borderTop: '1px solid #e2e8f0',
                  paddingTop: 14,
                }}
              >
                <summary
                  style={{
                    cursor: 'pointer',
                    fontSize: 13.5,
                    fontWeight: 700,
                    color: '#475569',
                    userSelect: 'none',
                  }}
                >
                  ⚙️ Optional: Custom SMTP Server (Gmail / SendGrid — only needed if not using WordPress Mailer)
                </summary>

                <div style={{ marginTop: 14 }}>
                  <NoticeBox notice={smtpNotice} />
                  <form onSubmit={saveSmtp} style={{ display: 'grid', gap: 10 }}>
                    <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: 10 }}>
                      <div>
                        <label style={labelStyle}>SMTP Host</label>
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
                      <label style={labelStyle}>Username / Mailbox</label>
                      <input
                        required
                        style={inputStyle}
                        placeholder="info@sunseekerstours.com"
                        value={smtp.user}
                        onChange={(e) => setSmtp({ ...smtp, user: e.target.value })}
                      />
                    </div>

                    <div>
                      <label style={labelStyle}>Password / App Password</label>
                      <input
                        type="password"
                        style={inputStyle}
                        placeholder={status?.smtpConfigured ? '••••••••••••' : 'App Password'}
                        value={smtp.pass}
                        required={!status?.smtpConfigured}
                        onChange={(e) => setSmtp({ ...smtp, pass: e.target.value })}
                        autoComplete="new-password"
                      />
                    </div>

                    <div>
                      <label style={labelStyle}>Sender (From)</label>
                      <input
                        style={inputStyle}
                        value={smtp.from}
                        onChange={(e) => setSmtp({ ...smtp, from: e.target.value })}
                      />
                    </div>

                    <div>
                      <Button type="submit" variant="secondary" disabled={savingSmtp}>
                        {savingSmtp ? 'Saving…' : 'Save Custom SMTP'}
                      </Button>
                    </div>
                  </form>
                </div>
              </details>
            </div>
          </Card>
        </div>
      )}
    </div>
  );
}
