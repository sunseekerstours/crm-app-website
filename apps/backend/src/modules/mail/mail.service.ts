import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '@app/prisma/prisma.service';
import { InvoiceStatus, LeadStage, TaskStatus } from '@prisma/client';
import * as nodemailer from 'nodemailer';
import type { Transporter } from 'nodemailer';
import {
  SaveMailRelayConfigDto,
  SaveNotificationSettingsDto,
  SaveSmtpConfigDto,
} from './dto/mail-settings.dto';

export interface SendMailOptions {
  to: string | string[];
  subject: string;
  html?: string;
  text?: string;
  from?: string;
  replyTo?: string;
}

export interface BookingEmailData {
  to: string;
  customerName: string;
  bookingReference: string;
  tourTitle?: string;
  startDate?: string;
  endDate?: string;
  totalAmount?: number;
  currency?: string;
}

export interface InvoiceEmailData {
  to: string;
  customerName: string;
  invoiceNumber: string;
  amount: number;
  currency: string;
  dueDate?: string;
  status: string;
  viewUrl?: string;
}

export interface PaymentReceiptData {
  to: string;
  customerName: string;
  receiptNumber: string;
  amount: number;
  currency: string;
  paymentMethod: string;
  transactionRef?: string;
  date: string;
}

export interface EmailNotificationSettings {
  recipients: string[];
  notifyAssignedAgent: boolean;
  notifyOnNewLead: boolean;
  notifyOnPayment: boolean;
  notifyOnAutomations: boolean;
  digestEnabled: boolean;
  digestIntervalHours: number;
  lastDigestSentAt: string | null;
}

const CRM_BASE_URL =
  process.env.CRM_APP_URL || 'https://sunseekers-crm-69-62-106-189.sslip.io';
const DEFAULT_WP_RELAY_URL =
  process.env.WP_MAIL_RELAY_URL || 'https://sunseekerstours.com/wp-json/sunseekers-crm/v1/send-mail';

@Injectable()
export class MailService implements OnModuleInit {
  private readonly logger = new Logger(MailService.name);
  private transporter: Transporter | null = null;
  private isConfigured = false;
  private activeHost: string | null = null;
  private activePort: number | null = null;
  private activeSecure = false;
  private activeUser: string | null = null;
  private defaultFrom = 'Sunseekers Tours <noreply@sunseekerstours.com>';
  private defaultReplyTo = '';
  private deliveryMode: 'AUTO' | 'WP_RELAY' | 'SMTP' = 'AUTO';
  private wpRelayEnabled = true;
  private wpRelayUrl = DEFAULT_WP_RELAY_URL;

  constructor(
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
  ) {}

  async onModuleInit() {
    await this.initTransporter();
  }

  private async getSettingMap(keys: string[]): Promise<Record<string, string>> {
    try {
      const rows = await this.prisma.siteSetting.findMany({
        where: { key: { in: keys } },
      });
      const out: Record<string, string> = {};
      for (const r of rows) {
        if (r.value !== null && r.value !== undefined) {
          out[r.key] = r.value;
        }
      }
      return out;
    } catch {
      return {};
    }
  }

  private async upsertSetting(key: string, value: string, group = 'mail', description?: string) {
    await this.prisma.siteSetting.upsert({
      where: { key },
      update: { value, group, ...(description ? { description } : {}) },
      create: { key, value, group, description: description || key, isPublic: false },
    });
  }

  /**
   * Initializes or re-initializes the nodemailer transport from DB SiteSettings (falling back to .env).
   */
  public async initTransporter(): Promise<{ verified: boolean; error?: string }> {
    const envSmtp = this.config.get<{
      enabled: boolean;
      host: string;
      port: number;
      secure: boolean;
      user: string;
      pass: string;
      from: string;
      replyTo?: string;
    }>('smtp');

    const db = await this.getSettingMap([
      'smtp_host',
      'smtp_port',
      'smtp_secure',
      'smtp_user',
      'smtp_pass',
      'smtp_from',
      'smtp_reply_to',
      'mail_delivery_mode',
      'wp_mail_relay_enabled',
      'wp_mail_relay_url',
    ]);

    const mode = (db.mail_delivery_mode || 'AUTO').toUpperCase();
    this.deliveryMode =
      mode === 'WP_RELAY' || mode === 'SMTP' ? (mode as 'WP_RELAY' | 'SMTP') : 'AUTO';
    this.wpRelayEnabled = db.wp_mail_relay_enabled !== 'false';
    this.wpRelayUrl = (db.wp_mail_relay_url || DEFAULT_WP_RELAY_URL).trim() || DEFAULT_WP_RELAY_URL;

    const host = (db.smtp_host || envSmtp?.host || '').trim();
    const user = (db.smtp_user || envSmtp?.user || '').trim();
    const pass = db.smtp_pass !== undefined && db.smtp_pass !== '' ? db.smtp_pass : envSmtp?.pass || '';
    const port = db.smtp_port ? parseInt(db.smtp_port, 10) : envSmtp?.port || 587;
    const secure =
      db.smtp_secure !== undefined
        ? db.smtp_secure === 'true'
        : envSmtp?.secure ?? port === 465;

    this.defaultFrom =
      (db.smtp_from || envSmtp?.from || '').trim() ||
      'Sunseekers Tours <noreply@sunseekerstours.com>';
    this.defaultReplyTo = (db.smtp_reply_to || envSmtp?.replyTo || '').trim();

    if (!host || !user) {
      this.logger.warn(
        'External SMTP is not yet configured (missing host or user). Configure SMTP in Admin -> Settings -> Email.',
      );
      this.transporter = null;
      this.isConfigured = false;
      this.activeHost = null;
      this.activePort = port;
      this.activeSecure = secure;
      this.activeUser = null;
      return { verified: false, error: 'Missing SMTP host or username' };
    }

    try {
      this.transporter = nodemailer.createTransport({
        host,
        port: port || (secure ? 465 : 587),
        secure,
        auth: { user, pass },
        tls: { rejectUnauthorized: false },
      });

      this.activeHost = host;
      this.activePort = port;
      this.activeSecure = secure;
      this.activeUser = user;
      this.isConfigured = true;

      try {
        await this.transporter.verify();
        this.logger.log(`SMTP server verified ready (${user}@${host}:${port})`);
        return { verified: true };
      } catch (verifyErr: any) {
        this.logger.error(`SMTP connection verification warning: ${verifyErr?.message}`);
        return { verified: false, error: verifyErr?.message };
      }
    } catch (err: any) {
      this.logger.error(`Failed to create SMTP transporter: ${err?.message}`);
      this.transporter = null;
      this.isConfigured = false;
      return { verified: false, error: err?.message };
    }
  }

  private getRelaySecret(): string {
    return (
      this.config.get<string>('jetpackCrm.webhookSecret') ||
      process.env.JETPACK_CRM_WEBHOOK_SECRET ||
      ''
    ).trim();
  }

  private filterDeliverableEmails(raw: string | string[]): string[] {
    const list = (Array.isArray(raw) ? raw : String(raw).split(/[,;\n]+/))
      .map((e) => e.trim().toLowerCase())
      .filter((e) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e))
      .filter(
        (e) =>
          !e.endsWith('.local') &&
          !e.endsWith('.localhost') &&
          !e.endsWith('.test') &&
          !e.endsWith('.invalid') &&
          !e.endsWith('.example'),
      );
    return Array.from(new Set(list));
  }

  public async probeWpRelay(): Promise<{
    reachable: boolean;
    version?: string;
    adminEmail?: string;
    recentError?: string | null;
    error?: string;
  }> {
    const secret = this.getRelaySecret();
    if (!this.wpRelayEnabled || !this.wpRelayUrl || !secret) {
      return { reachable: false, error: 'Relay disabled or webhook secret missing' };
    }
    const statusUrl = this.wpRelayUrl.replace(/\/send-mail\/?$/, '/mail-status');
    try {
      const res = await fetch(statusUrl, {
        method: 'GET',
        headers: {
          'x-sunseekers-webhook-secret': secret,
          Accept: 'application/json',
        },
        cache: 'no-store',
        signal: AbortSignal.timeout(6000),
      });
      if (!res.ok) {
        return {
          reachable: false,
          error:
            res.status === 404
              ? 'Update sunseekers-crm-bridge plugin on WordPress to v1.2.0 to enable mail relay'
              : `HTTP ${res.status}`,
        };
      }
      const data: any = await res.json().catch(() => ({}));
      return {
        reachable: Boolean(data?.ok),
        version: data?.version,
        adminEmail: data?.admin_email,
        recentError: data?.recent_mail_error || null,
      };
    } catch (err: any) {
      return { reachable: false, error: err?.message || 'Connection failed' };
    }
  }

  public async getStatus(checkRelay = false) {
    const relayConfigured = this.wpRelayEnabled && Boolean(this.wpRelayUrl) && Boolean(this.getRelaySecret());
    const relayProbe = checkRelay ? await this.probeWpRelay() : null;
    const effectiveMode =
      this.deliveryMode === 'WP_RELAY'
        ? 'WP_RELAY'
        : this.deliveryMode === 'SMTP'
          ? 'SMTP'
          : this.isConfigured
            ? 'SMTP'
            : relayConfigured
              ? 'WP_RELAY'
              : 'SIMULATED';

    return {
      configured: this.isConfigured || relayConfigured,
      smtpConfigured: this.isConfigured,
      deliveryMode: this.deliveryMode,
      effectiveMode,
      wpRelayEnabled: this.wpRelayEnabled,
      wpRelayUrl: this.wpRelayUrl,
      wpRelaySecretSet: Boolean(this.getRelaySecret()),
      wpRelayProbe: relayProbe,
      host: this.activeHost,
      port: this.activePort || 587,
      secure: this.activeSecure,
      user: this.activeUser,
      from: this.defaultFrom,
      replyTo: this.defaultReplyTo || null,
    };
  }

  public async saveRelayConfig(dto: SaveMailRelayConfigDto) {
    if (dto.deliveryMode !== undefined) {
      await this.upsertSetting('mail_delivery_mode', dto.deliveryMode, 'mail', 'Email Delivery Mode');
    }
    if (dto.wpRelayEnabled !== undefined) {
      await this.upsertSetting('wp_mail_relay_enabled', String(dto.wpRelayEnabled), 'mail');
    }
    if (dto.wpRelayUrl !== undefined && dto.wpRelayUrl.trim()) {
      await this.upsertSetting('wp_mail_relay_url', dto.wpRelayUrl.trim(), 'mail');
    }
    await this.initTransporter();
    return this.getStatus(true);
  }

  public async saveSmtpConfig(dto: SaveSmtpConfigDto) {
    await this.upsertSetting('smtp_host', dto.host.trim(), 'mail', 'SMTP Server Host');
    await this.upsertSetting(
      'smtp_port',
      String(dto.port || (dto.secure ? 465 : 587)),
      'mail',
      'SMTP Server Port',
    );
    await this.upsertSetting(
      'smtp_secure',
      String(dto.secure ?? dto.port === 465),
      'mail',
      'SMTP SSL/TLS',
    );
    await this.upsertSetting('smtp_user', dto.user.trim(), 'mail', 'SMTP Username');
    if (dto.pass && dto.pass.trim() !== '') {
      await this.upsertSetting('smtp_pass', dto.pass, 'mail', 'SMTP Password');
    }
    if (dto.from !== undefined) {
      await this.upsertSetting('smtp_from', dto.from.trim(), 'mail', 'Default Sender From');
    }
    if (dto.replyTo !== undefined) {
      await this.upsertSetting('smtp_reply_to', dto.replyTo.trim(), 'mail', 'Default Reply-To');
    }

    const check = await this.initTransporter();
    return {
      success: true,
      verified: check.verified,
      verifyError: check.error || null,
      status: this.getStatus(),
    };
  }

  // ===========================================================================
  // Notification Recipients & Automated Digest Configuration
  // ===========================================================================
  public async getNotificationSettings(): Promise<EmailNotificationSettings> {
    const db = await this.getSettingMap([
      'email_notify_recipients',
      'email_notify_assigned_agent',
      'email_notify_on_new_lead',
      'email_notify_on_payment',
      'email_notify_on_automations',
      'email_digest_enabled',
      'email_digest_interval_hours',
      'email_digest_last_sent_at',
    ]);

    const recipients = (db.email_notify_recipients || '')
      .split(/[,;\n]+/)
      .map((e) => e.trim().toLowerCase())
      .filter((e) => e.includes('@'));

    return {
      recipients: Array.from(new Set(recipients)),
      notifyAssignedAgent: db.email_notify_assigned_agent !== 'false',
      notifyOnNewLead: db.email_notify_on_new_lead !== 'false',
      notifyOnPayment: db.email_notify_on_payment !== 'false',
      notifyOnAutomations: db.email_notify_on_automations !== 'false',
      digestEnabled: db.email_digest_enabled !== 'false',
      digestIntervalHours: db.email_digest_interval_hours
        ? Math.max(1, parseInt(db.email_digest_interval_hours, 10) || 24)
        : 24,
      lastDigestSentAt: db.email_digest_last_sent_at || null,
    };
  }

  public async saveNotificationSettings(dto: SaveNotificationSettingsDto) {
    if (dto.recipients !== undefined) {
      const clean = Array.from(
        new Set(dto.recipients.map((e) => e.trim().toLowerCase()).filter((e) => e.includes('@'))),
      );
      await this.upsertSetting(
        'email_notify_recipients',
        clean.join(','),
        'notifications',
        'Staff/management email addresses receiving automated CRM alerts',
      );
    }
    if (dto.notifyAssignedAgent !== undefined) {
      await this.upsertSetting(
        'email_notify_assigned_agent',
        String(dto.notifyAssignedAgent),
        'notifications',
      );
    }
    if (dto.notifyOnNewLead !== undefined) {
      await this.upsertSetting(
        'email_notify_on_new_lead',
        String(dto.notifyOnNewLead),
        'notifications',
      );
    }
    if (dto.notifyOnPayment !== undefined) {
      await this.upsertSetting(
        'email_notify_on_payment',
        String(dto.notifyOnPayment),
        'notifications',
      );
    }
    if (dto.notifyOnAutomations !== undefined) {
      await this.upsertSetting(
        'email_notify_on_automations',
        String(dto.notifyOnAutomations),
        'notifications',
      );
    }
    if (dto.digestEnabled !== undefined) {
      await this.upsertSetting(
        'email_digest_enabled',
        String(dto.digestEnabled),
        'notifications',
      );
    }
    if (dto.digestIntervalHours !== undefined) {
      await this.upsertSetting(
        'email_digest_interval_hours',
        String(dto.digestIntervalHours),
        'notifications',
      );
    }
    return this.getNotificationSettings();
  }

  private async resolveAlertRecipients(extraStaffEmails: (string | null | undefined)[] = []): Promise<string[]> {
    const cfg = await this.getNotificationSettings();
    const list = [...cfg.recipients];
    if (cfg.notifyAssignedAgent) {
      for (const e of extraStaffEmails) {
        if (e && e.includes('@')) {
          list.push(e.trim().toLowerCase());
        }
      }
    }
    return Array.from(new Set(list));
  }

  /**
   * Instant Email Notification when a client submits ANY WordPress form, Landing Page offer, or Website inquiry.
   */
  public async sendNewLeadAlertEmail(input: {
    leadId: string;
    name: string;
    email?: string | null;
    phone?: string | null;
    source?: string | null;
    campaign?: string | null;
    tourOrDestination?: string | null;
    assignedStaffName?: string | null;
    assignedStaffEmail?: string | null;
    noteSummary?: string | null;
  }): Promise<boolean> {
    const cfg = await this.getNotificationSettings();
    if (!cfg.notifyOnNewLead) return false;

    const recipients = await this.resolveAlertRecipients([input.assignedStaffEmail]);
    if (recipients.length === 0) return false;

    const subject = `New Client Inquiry: ${input.name} - ${input.tourOrDestination || input.campaign || 'Website Form'}`;

    const detailLines = [
      ['Client Name', input.name],
      ['Email', input.email || 'Not provided'],
      ['Phone / WhatsApp', input.phone || 'Not provided'],
      ['Tour / Interest', input.tourOrDestination || 'General Inquiry'],
      ['Source / Form', input.campaign || input.source || 'WordPress Website'],
      ['Assigned Rep', input.assignedStaffName || 'Unassigned'],
    ];

    const rowsHtml = detailLines
      .map(
        ([label, val]) =>
          `<p style="margin: 6px 0; font-size: 14px; color: #334155;"><strong>${this.escapeHtml(label)}:</strong> ${this.escapeHtml(String(val))}</p>`,
      )
      .join('');

    const cleanNote = (input.noteSummary || '')
      .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '')
      .trim();

    const noteBlock = cleanNote
      ? `<div style="margin-top: 14px; padding: 12px 14px; background: #f8fafc; border-left: 3px solid #008744; font-size: 13.5px; color: #334155; white-space: pre-line;">${this.escapeHtml(cleanNote)}</div>`
      : '';

    const contentHtml = `
      <p style="font-size: 15px; color: #334155; line-height: 1.6; margin-bottom: 14px;">
        A client just submitted a new inquiry into <strong>Sunseekers CRM</strong>:
      </p>
      <div style="background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 14px 18px;">
        ${rowsHtml}
      </div>
      ${noteBlock}
    `;

    const text = [
      'New Client Form Submission - Sunseekers CRM',
      ...detailLines.map(([l, v]) => `${l}: ${v}`),
      ...(cleanNote ? ['', cleanNote] : []),
    ].join('\n');

    const html = this.buildBaseTemplate({
      title: 'New Client Form Submission',
      contentHtml,
      actionBtn: { text: 'Open Lead in Sunseekers CRM', url: `${CRM_BASE_URL}/leads` },
    });

    try {
      await this.sendMail({
        to: recipients,
        subject,
        text,
        html,
      });
      return true;
    } catch (err: any) {
      this.logger.warn(`Failed to send new-lead email alert: ${err?.message}`);
      return false;
    }
  }

  /**
   * Event-driven & Sweep Automation Email Alert (Overdue Invoices, Stale Leads, Payments, Quote Follow-Ups)
   */
  public async sendAutomationEventEmail(input: {
    category: 'PAYMENT' | 'AUTOMATION';
    subject: string;
    heading: string;
    intro: string;
    items: string[];
    actionText?: string;
    actionPath?: string;
    extraStaffEmails?: (string | null | undefined)[];
  }): Promise<boolean> {
    const cfg = await this.getNotificationSettings();
    if (input.category === 'PAYMENT' && !cfg.notifyOnPayment) return false;
    if (input.category === 'AUTOMATION' && !cfg.notifyOnAutomations) return false;

    const recipients = await this.resolveAlertRecipients(input.extraStaffEmails || []);
    if (recipients.length === 0 || input.items.length === 0) return false;

    const listHtml = input.items
      .map(
        (item) =>
          `<li style="padding: 8px 0; border-bottom: 1px solid #e2e8f0; color: #0f172a; font-size: 14px;">${this.escapeHtml(item)}</li>`,
      )
      .join('');

    const contentHtml = `
      <p style="font-size: 15px; color: #334155; line-height: 1.6; margin-bottom: 16px;">
        ${this.escapeHtml(input.intro)}
      </p>
      <ul style="list-style: none; margin: 0; padding: 14px 18px; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px;">
        ${listHtml}
      </ul>
    `;

    const html = this.buildBaseTemplate({
      title: input.heading,
      contentHtml,
      actionBtn: {
        text: input.actionText || 'Open Sunseekers CRM →',
        url: `${CRM_BASE_URL}${input.actionPath || '/'}`,
      },
    });

    try {
      await this.sendMail({
        to: recipients,
        subject: `[Sunseekers Automation] ${input.subject}`,
        html,
      });
      return true;
    } catch (err: any) {
      this.logger.warn(`Failed to send automation alert email: ${err?.message}`);
      return false;
    }
  }

  /**
   * Periodic Automated Summary Digest ("notifies users from time to time")
   */
  public async sendPeriodicDigestEmail(force = false): Promise<{
    sent: boolean;
    reason?: string;
    recipients?: string[];
  }> {
    const cfg = await this.getNotificationSettings();
    if (!force && !cfg.digestEnabled) {
      return { sent: false, reason: 'Periodic digest is disabled' };
    }

    const now = new Date();
    if (!force && cfg.lastDigestSentAt) {
      const last = new Date(cfg.lastDigestSentAt);
      const elapsedHours = (now.getTime() - last.getTime()) / 3600000;
      if (!isNaN(elapsedHours) && elapsedHours < cfg.digestIntervalHours) {
        return {
          sent: false,
          reason: `Next digest due in ${(cfg.digestIntervalHours - elapsedHours).toFixed(1)}h`,
        };
      }
    }

    const recipients = cfg.recipients;
    if (recipients.length === 0) {
      return { sent: false, reason: 'No notification recipient emails configured yet' };
    }

    const lookbackHours = cfg.digestIntervalHours || 24;
    const since = new Date(now.getTime() - lookbackHours * 3600000);
    const next7Days = new Date(now.getTime() + 7 * 24 * 3600000);
    const inactiveCutoff = new Date(now.getTime() - 48 * 3600000);

    const [
      recentLeads,
      uncontactedCount,
      inactiveLeads,
      overdueTasksCount,
      overdueInvoicesCount,
      pendingQuotesCount,
      upcomingFleetCount,
    ] = await Promise.all([
      this.prisma.lead.findMany({
        where: { createdAt: { gte: since } },
        orderBy: { createdAt: 'desc' },
        take: 10,
        include: { assignedUser: { select: { firstName: true, lastName: true } } },
      }),
      this.prisma.lead.count({ where: { stage: LeadStage.NEW } }),
      this.prisma.lead.findMany({
        where: {
          stage: { in: [LeadStage.NEW, LeadStage.CONTACTED] },
          updatedAt: { lt: inactiveCutoff },
        },
        orderBy: { updatedAt: 'asc' },
        take: 10,
        include: { assignedUser: { select: { firstName: true, lastName: true } } },
      }),
      this.prisma.task.count({
        where: { status: TaskStatus.PENDING, dueDate: { lt: now } },
      }),
      this.prisma.invoice.count({
        where: {
          OR: [
            { status: InvoiceStatus.OVERDUE },
            {
              status: { in: [InvoiceStatus.ISSUED, InvoiceStatus.PARTIALLY_PAID] },
              dueDate: { lt: now },
            },
          ],
        },
      }),
      this.prisma.quote.count({
        where: { status: 'SENT' },
      }),
      this.prisma.fleetBooking.count({
        where: { startDate: { gte: now, lte: next7Days } },
      }),
    ]);

    const recentLeadsHtml =
      recentLeads.length > 0
        ? `<h3 style="font-size: 15px; color: #0f172a; margin: 22px 0 10px;">Recent Inquiries (Last ${lookbackHours}h)</h3>
           <ul style="list-style: none; padding: 12px 16px; margin: 0; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px;">
             ${recentLeads
               .map((l) => {
                 const nm = `${l.firstName || ''} ${l.lastName || ''}`.trim() || l.email || 'Lead';
                 const rep = l.assignedUser
                   ? `${l.assignedUser.firstName || ''} ${l.assignedUser.lastName || ''}`.trim()
                   : 'Unassigned';
                 return `<li style="padding: 7px 0; border-bottom: 1px solid #e2e8f0; font-size: 13.5px; color: #334155;">
                   <strong>${this.escapeHtml(nm)}</strong> • ${this.escapeHtml(l.interestedTour || l.destination || l.campaign || 'General')}
                   <span style="color: #64748b;">(${this.escapeHtml(l.phone || l.email || 'No contact')} — Rep: ${this.escapeHtml(rep)})</span>
                 </li>`;
               })
               .join('')}
           </ul>`
        : `<p style="font-size: 13.5px; color: #64748b; margin-top: 16px;">No new web/form inquiries arrived in the last ${lookbackHours} hours.</p>`;

    const inactiveLeadsHtml =
      inactiveLeads.length > 0
        ? `<h3 style="font-size: 15px; color: #b45309; margin: 22px 0 10px;">⚠️ Inactive Leads Needing Follow-Up (&gt;48h)</h3>
           <ul style="list-style: none; padding: 12px 16px; margin: 0; background: #fffbeb; border: 1px solid #fde68a; border-radius: 8px;">
             ${inactiveLeads
               .map((l) => {
                 const nm = `${l.firstName || ''} ${l.lastName || ''}`.trim() || l.email || 'Lead';
                 const rep = l.assignedUser
                   ? `${l.assignedUser.firstName || ''} ${l.assignedUser.lastName || ''}`.trim()
                   : 'Unassigned';
                 return `<li style="padding: 7px 0; border-bottom: 1px solid #fde68a; font-size: 13.5px; color: #78350f;">
                   <strong>${this.escapeHtml(nm)}</strong> • ${this.escapeHtml(l.interestedTour || l.destination || l.campaign || 'Trip inquiry')}
                   <span style="color: #92400e;">(Rep: ${this.escapeHtml(rep)})</span>
                 </li>`;
               })
               .join('')}
           </ul>`
        : '';

    const contentHtml = `
      <p style="font-size: 15px; color: #334155; line-height: 1.6; margin-bottom: 18px;">
        Here is your daily <strong>Sunseekers CRM</strong> activity &amp; follow-up summary:
      </p>
      <table style="width: 100%; border-collapse: collapse; font-size: 14px; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px;">
        <tr>
          <td style="padding: 12px 16px; border-bottom: 1px solid #e2e8f0; color: #475569;">🆕 New Leads (Last ${lookbackHours}h)</td>
          <td style="padding: 12px 16px; border-bottom: 1px solid #e2e8f0; font-weight: 800; color: #008744; text-align: right;">${recentLeads.length}</td>
        </tr>
        <tr>
          <td style="padding: 12px 16px; border-bottom: 1px solid #e2e8f0; color: #475569;">📞 Open "NEW" Leads Awaiting Outreach</td>
          <td style="padding: 12px 16px; border-bottom: 1px solid #e2e8f0; font-weight: 800; color: #ea580c; text-align: right;">${uncontactedCount}</td>
        </tr>
        <tr>
          <td style="padding: 12px 16px; border-bottom: 1px solid #e2e8f0; color: #475569;">⚠️ Inactive Leads (&gt;48h without update)</td>
          <td style="padding: 12px 16px; border-bottom: 1px solid #e2e8f0; font-weight: 800; color: #b45309; text-align: right;">${inactiveLeads.length}</td>
        </tr>
        <tr>
          <td style="padding: 12px 16px; border-bottom: 1px solid #e2e8f0; color: #475569;">⏰ Overdue Follow-Up Tasks</td>
          <td style="padding: 12px 16px; border-bottom: 1px solid #e2e8f0; font-weight: 800; color: #dc2626; text-align: right;">${overdueTasksCount}</td>
        </tr>
        <tr>
          <td style="padding: 12px 16px; border-bottom: 1px solid #e2e8f0; color: #475569;">🧾 Overdue Invoices</td>
          <td style="padding: 12px 16px; border-bottom: 1px solid #e2e8f0; font-weight: 800; color: #0f172a; text-align: right;">${overdueInvoicesCount}</td>
        </tr>
        <tr>
          <td style="padding: 12px 16px; border-bottom: 1px solid #e2e8f0; color: #475569;">📄 Pending Quotes Sent</td>
          <td style="padding: 12px 16px; border-bottom: 1px solid #e2e8f0; font-weight: 800; color: #0f172a; text-align: right;">${pendingQuotesCount}</td>
        </tr>
        <tr>
          <td style="padding: 12px 16px; color: #475569;">🚌 Fleet Departures (Next 7 Days)</td>
          <td style="padding: 12px 16px; font-weight: 800; color: #0f172a; text-align: right;">${upcomingFleetCount}</td>
        </tr>
      </table>
      ${recentLeadsHtml}
      ${inactiveLeadsHtml}
    `;

    const html = this.buildBaseTemplate({
      title: 'Automated CRM Activity & Follow-Up Digest',
      contentHtml,
      actionBtn: { text: 'Review Leads & Tasks in CRM →', url: `${CRM_BASE_URL}/leads` },
    });

    await this.sendMail({
      to: recipients,
      subject: `[Sunseekers CRM] Automated Operations & Leads Summary (${now.toISOString().slice(0, 10)})`,
      html,
    });

    await this.upsertSetting(
      'email_digest_last_sent_at',
      now.toISOString(),
      'notifications',
      'Timestamp of last automated email digest',
    );

    return { sent: true, recipients };
  }

  /**
   * Primary method to send an email via SMTP or WordPress wp_mail() relay (zero SMTP config needed).
   */
  async sendMail(
    options: SendMailOptions,
  ): Promise<{ success: boolean; messageId?: string; simulated?: boolean; transport?: string }> {
    const from = options.from || this.defaultFrom;
    const replyTo = options.replyTo || this.defaultReplyTo || undefined;
    const deliverable = this.filterDeliverableEmails(options.to);
    if (deliverable.length === 0) {
      this.logger.debug(
        `[Mail Skipped] No deliverable external recipient in "${Array.isArray(options.to) ? options.to.join(', ') : options.to}"`,
      );
      return {
        success: true,
        simulated: true,
        transport: 'skipped-local',
        messageId: 'skipped-local-' + Date.now(),
      };
    }
    const to = deliverable.join(', ');

    const useSmtp =
      this.isConfigured &&
      this.transporter &&
      (this.deliveryMode === 'SMTP' || this.deliveryMode === 'AUTO');

    if (useSmtp && this.transporter) {
      try {
        const info = await this.transporter.sendMail({
          from,
          to,
          replyTo,
          subject: options.subject,
          text: options.text || this.stripHtml(options.html || ''),
          html: options.html,
        });

        this.logger.log(`Email delivered via SMTP to ${to} [MessageId: ${info.messageId}]`);
        return { success: true, simulated: false, transport: 'smtp', messageId: info.messageId };
      } catch (error: any) {
        this.logger.error(`SMTP delivery failed to ${to}: ${error.message}`);
        if (this.deliveryMode === 'SMTP') throw error;
      }
    }

    const relaySecret = this.getRelaySecret();
    const canRelay =
      this.wpRelayEnabled &&
      Boolean(this.wpRelayUrl) &&
      Boolean(relaySecret) &&
      this.deliveryMode !== 'SMTP';

    if (canRelay) {
      // Try sending to all configured recipients in one single batch first
      try {
        const batchRes = await fetch(this.wpRelayUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-sunseekers-webhook-secret': relaySecret,
          },
          body: JSON.stringify({
            to: deliverable.join(', '),
            from,
            subject: options.subject,
            html: options.html,
            text: options.text || this.stripHtml(options.html || ''),
            ...(replyTo ? { replyTo } : {}),
          }),
          signal: AbortSignal.timeout(15000),
        });

        const batchPayload: any = await batchRes.json().catch(() => ({}));
        if (batchRes.ok && batchPayload?.success) {
          this.logger.log(`Email delivered via WordPress wp_mail() relay to ${deliverable.join(', ')}`);
          return {
            success: true,
            simulated: false,
            transport: 'wp_mail',
            messageId: 'wp-mail-' + Date.now(),
          };
        }
        if (deliverable.length === 1) {
          const errMsg = batchPayload?.detail || batchPayload?.message || `HTTP ${batchRes.status}`;
          throw new Error(`WordPress Mail Relay failed: ${errMsg}`);
        }
      } catch (batchErr: any) {
        if (deliverable.length === 1) {
          this.logger.warn(`WordPress Mail Relay error for ${deliverable[0]}: ${batchErr?.message}`);
          throw batchErr;
        }
        this.logger.warn(
          `[WordPress Mail Relay] Batch send failed (${batchErr?.message}); retrying individually for ${deliverable.length} recipients.`,
        );
      }

      // Fallback: send individually if batch failed on multi-recipient host restrictions
      let deliveredCount = 0;
      let lastError: Error | null = null;

      for (const recipient of deliverable) {
        try {
          const res = await fetch(this.wpRelayUrl, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-sunseekers-webhook-secret': relaySecret,
            },
            body: JSON.stringify({
              to: recipient,
              from,
              subject: options.subject,
              html: options.html,
              text: options.text || this.stripHtml(options.html || ''),
              ...(replyTo ? { replyTo } : {}),
            }),
            signal: AbortSignal.timeout(15000),
          });

          const payload: any = await res.json().catch(() => ({}));
          if (!res.ok || !payload?.success) {
            const errMsg = payload?.detail || payload?.message || `HTTP ${res.status}`;
            this.logger.warn(`[WordPress Mail Relay] Could not send to ${recipient} (${errMsg}).`);
            lastError = new Error(`WordPress Mail Relay failed: ${errMsg}`);
            continue;
          }

          deliveredCount++;
          this.logger.log(`Email delivered via WordPress wp_mail() relay to ${recipient}`);
        } catch (err: any) {
          this.logger.warn(`WordPress Mail Relay error for ${recipient}: ${err?.message}`);
          lastError = err;
        }
      }

      if (deliveredCount > 0) {
        return {
          success: true,
          simulated: false,
          transport: 'wp_mail',
          messageId: 'wp-mail-' + Date.now(),
        };
      }
      throw lastError || new Error('WordPress Mail Relay failed');
    }

    this.logger.warn(
      `[Mail Simulated] To: ${to} | Subject: "${options.subject}" (Activate WordPress Mail Relay plugin or SMTP in Admin -> Settings -> Email)`,
    );
    return { success: true, simulated: true, transport: 'simulated', messageId: 'simulated-' + Date.now() };
  }

  async sendNotificationEmail(
    to: string,
    title: string,
    message: string,
    actionUrl?: string,
  ): Promise<boolean> {
    const subject = `[Sunseekers] ${title}`;
    const html = this.buildBaseTemplate({
      title,
      contentHtml: `<p style="font-size: 15px; color: #334155; line-height: 1.6; margin-bottom: 24px;">${this.escapeHtml(
        message,
      )}</p>`,
      actionBtn: actionUrl ? { text: 'View in Dashboard', url: actionUrl } : undefined,
    });

    try {
      await this.sendMail({ to, subject, html });
      return true;
    } catch (err: any) {
      this.logger.warn(`Could not dispatch notification email to ${to}: ${err.message}`);
      return false;
    }
  }

  async sendPasswordResetEmail(to: string, resetToken: string, appUrl?: string): Promise<boolean> {
    const baseUrl = appUrl || process.env.ADMIN_URL || 'https://sunseekers-admin-69-62-106-189.sslip.io';
    const resetLink = `${baseUrl}/reset-password?token=${resetToken}`;
    const subject = 'Reset Your Sunseekers CRM Password';

    const contentHtml = `
      <p style="font-size: 15px; color: #334155; line-height: 1.6;">
        We received a request to reset your password for your Sunseekers CRM account.
      </p>
      <p style="font-size: 15px; color: #334155; line-height: 1.6;">
        Click the button below to set a new password. This link will expire in 1 hour.
      </p>
      <p style="font-size: 13px; color: #64748b; line-height: 1.5; margin-top: 16px;">
        If you did not request this password reset, please ignore this email or contact your administrator immediately.
      </p>
    `;

    const html = this.buildBaseTemplate({
      title: 'Password Reset Request',
      contentHtml,
      actionBtn: { text: 'Reset Password', url: resetLink },
    });

    try {
      await this.sendMail({ to, subject, html });
      return true;
    } catch (err: any) {
      this.logger.warn(`Could not send password reset to ${to}: ${err.message}`);
      return false;
    }
  }

  async sendBookingConfirmation(data: BookingEmailData): Promise<boolean> {
    const subject = `Booking Confirmation - Ref: ${data.bookingReference}`;
    const amountStr =
      data.totalAmount != null
        ? `${data.currency || 'USD'} ${data.totalAmount.toLocaleString()}`
        : '';

    const contentHtml = `
      <p style="font-size: 15px; color: #334155; line-height: 1.6;">
        Dear <strong>${this.escapeHtml(data.customerName)}</strong>,
      </p>
      <p style="font-size: 15px; color: #334155; line-height: 1.6;">
        Thank you for choosing Sunseekers Tours! Your booking has been received and confirmed.
      </p>
      <div style="background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 20px; margin: 20px 0;">
        <table style="width: 100%; border-collapse: collapse; font-size: 14px;">
          <tr>
            <td style="padding: 8px 0; color: #64748b;">Booking Reference:</td>
            <td style="padding: 8px 0; color: #0f172a; font-weight: 600; text-align: right;">${this.escapeHtml(data.bookingReference)}</td>
          </tr>
          ${
            data.tourTitle
              ? `
          <tr>
            <td style="padding: 8px 0; color: #64748b;">Tour / Package:</td>
            <td style="padding: 8px 0; color: #0f172a; font-weight: 600; text-align: right;">${this.escapeHtml(data.tourTitle)}</td>
          </tr>`
              : ''
          }
          ${
            data.startDate
              ? `
          <tr>
            <td style="padding: 8px 0; color: #64748b;">Departure Date:</td>
            <td style="padding: 8px 0; color: #0f172a; font-weight: 600; text-align: right;">${this.escapeHtml(data.startDate)}</td>
          </tr>`
              : ''
          }
          ${
            amountStr
              ? `
          <tr style="border-top: 1px solid #cbd5e1;">
            <td style="padding: 12px 0 4px; color: #0f172a; font-weight: 600;">Total Amount:</td>
            <td style="padding: 12px 0 4px; color: #ea580c; font-weight: 700; font-size: 16px; text-align: right;">${amountStr}</td>
          </tr>`
              : ''
          }
        </table>
      </div>
      <p style="font-size: 14px; color: #64748b; line-height: 1.6;">
        Our travel specialist is reviewing your itinerary and will be in touch with further travel details.
      </p>
    `;

    const html = this.buildBaseTemplate({
      title: 'Your Booking Is Confirmed',
      contentHtml,
    });

    try {
      await this.sendMail({ to: data.to, subject, html });
      return true;
    } catch (err: any) {
      this.logger.warn(`Could not send booking confirmation to ${data.to}: ${err.message}`);
      return false;
    }
  }

  async sendInvoiceEmail(data: InvoiceEmailData): Promise<boolean> {
    const subject = `Invoice ${data.invoiceNumber} from Sunseekers Tours`;
    const amountStr = `${data.currency} ${data.amount.toLocaleString()}`;

    const contentHtml = `
      <p style="font-size: 15px; color: #334155; line-height: 1.6;">
        Dear <strong>${this.escapeHtml(data.customerName)}</strong>,
      </p>
      <p style="font-size: 15px; color: #334155; line-height: 1.6;">
        Here is the invoice <strong>${this.escapeHtml(data.invoiceNumber)}</strong> for your booking with Sunseekers Tours.
      </p>
      <div style="background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 20px; margin: 20px 0;">
        <table style="width: 100%; border-collapse: collapse; font-size: 14px;">
          <tr>
            <td style="padding: 8px 0; color: #64748b;">Invoice Number:</td>
            <td style="padding: 8px 0; color: #0f172a; font-weight: 600; text-align: right;">${this.escapeHtml(data.invoiceNumber)}</td>
          </tr>
          <tr>
            <td style="padding: 8px 0; color: #64748b;">Status:</td>
            <td style="padding: 8px 0; color: #0f172a; font-weight: 600; text-align: right;">${this.escapeHtml(data.status)}</td>
          </tr>
          ${
            data.dueDate
              ? `
          <tr>
            <td style="padding: 8px 0; color: #64748b;">Due Date:</td>
            <td style="padding: 8px 0; color: #0f172a; font-weight: 600; text-align: right;">${this.escapeHtml(data.dueDate)}</td>
          </tr>`
              : ''
          }
          <tr style="border-top: 1px solid #cbd5e1;">
            <td style="padding: 12px 0 4px; color: #0f172a; font-weight: 600;">Amount:</td>
            <td style="padding: 12px 0 4px; color: #0f172a; font-weight: 700; font-size: 16px; text-align: right;">${amountStr}</td>
          </tr>
        </table>
      </div>
    `;

    const html = this.buildBaseTemplate({
      title: 'Invoice Details',
      contentHtml,
      actionBtn: data.viewUrl ? { text: 'View Invoice', url: data.viewUrl } : undefined,
    });

    try {
      await this.sendMail({ to: data.to, subject, html });
      return true;
    } catch (err: any) {
      this.logger.warn(`Could not send invoice to ${data.to}: ${err.message}`);
      return false;
    }
  }

  private buildBaseTemplate(opts: {
    title: string;
    contentHtml: string;
    actionBtn?: { text: string; url: string };
  }): string {
    const actionBtn =
      opts.actionBtn && !opts.actionBtn.url.includes('sslip.io') ? opts.actionBtn : undefined;
    // Clean lightweight card matching the verified Send Test HTML structure (avoids spam/quarantine triggers)
    const cleanContent = opts.contentHtml.replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '');
    return `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; padding: 24px; color: #1e293b; max-width: 580px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 10px; background: #ffffff;">
        <div style="border-bottom: 2px solid #008744; padding-bottom: 12px; margin-bottom: 18px;">
          <div style="font-size: 12px; font-weight: 700; color: #008744; text-transform: uppercase; letter-spacing: 0.8px;">Sunseekers Tours CRM</div>
          <h2 style="margin: 4px 0 0; font-size: 19px; color: #0f172a;">${this.escapeHtml(opts.title)}</h2>
        </div>
        ${cleanContent}
        ${
          actionBtn
            ? `<div style="margin: 22px 0 6px;"><a href="${this.escapeHtml(actionBtn.url)}" style="display: inline-block; background-color: #008744; color: #ffffff; font-weight: 700; font-size: 14px; padding: 10px 20px; border-radius: 8px; text-decoration: none;">${this.escapeHtml(actionBtn.text)}</a></div>`
            : `<p style="margin: 18px 0 0; font-size: 13px; color: #64748b;">Log in to your Sunseekers CRM dashboard to view and follow up on this record.</p>`
        }
        <p style="margin: 20px 0 0; padding-top: 12px; border-top: 1px solid #e2e8f0; font-size: 11.5px; color: #94a3b8;">
          Sunseekers Tours Ltd. &bull; Accra, Ghana &bull; +233 302 227 084
        </p>
      </div>
    `.trim();
  }

  private escapeHtml(str: string): string {
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  private stripHtml(html: string): string {
    return html
      .replace(/<head[\s\S]*?<\/head>/gi, '')
      .replace(/<style[\s\S]*?<\/style>/gi, '')
      .replace(/<[^>]*>?/gm, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }
}
