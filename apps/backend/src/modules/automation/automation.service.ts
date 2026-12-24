import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '@app/prisma/prisma.service';
import { AuditService } from '@app/modules/audit/audit.service';
import { NotificationsService } from '@app/modules/notifications/notifications.service';
import {
  AuditableAction,
  BookingStatus,
  InvoiceStatus,
  LeadStage,
  NotificationType,
  UserStatus,
} from '@prisma/client';

import { SalesAutomationService } from './sales-automation.service';
import { JetpackCrmService } from '@app/modules/jetpack-crm/jetpack-crm.service';
import { TelegramService } from '@app/modules/telegram/telegram.service';
import { MailService } from '@app/modules/mail/mail.service';

const OPERATIONS_ROLES = ['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'OPERATIONS_STAFF'];
const FINANCE_ROLES = ['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'FINANCE'];

export interface RunSummary {
  invoiceOverdue: number;
  paymentReminders: number;
  leadFollowUps: number;
  inactivityEscalations?: number;
  quoteFollowUps?: number;
  jetpackSynced?: number;
}

@Injectable()
export class AutomationService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AutomationService.name);
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
    private readonly salesAutomation: SalesAutomationService,
    private readonly jetpackCrm: JetpackCrmService,
    private readonly telegram: TelegramService,
    private readonly mail: MailService,
  ) {}

  onModuleInit(): void {
    if (!this.config.get<boolean>('automation.enabled')) {
      this.logger.log('Automation scheduler disabled (AUTOMATION_ENABLED != true)');
      return;
    }
    const interval = this.config.get<number>('automation.intervalMs') ?? 3600000;
    this.timer = setInterval(() => {
      this.run().catch((err) =>
        this.logger.error('Automated reminder sweep failed', (err as Error)?.stack),
      );
    }, interval);
    this.timer.unref?.();
    this.logger.log(`Automation scheduler enabled (every ${interval}ms)`);

    // Run an initial sweep 15s after startup so system does not wait 1 full hour
    setTimeout(() => {
      this.run().catch((err) =>
        this.logger.warn(`Startup automation sweep failed: ${err?.message}`),
      );
    }, 15000).unref?.();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /**
   * Pull new Jetpack CRM contacts into Customers/Leads. Jetpack CRM is the hub:
   * WordPress form submissions land there first, then flow into the CRM here.
   * Idempotent - contacts already present are matched on email/phone and skipped.
   */
  private async syncJetpackContacts() {
    if (!this.jetpackCrm.isEnabled()) return null;

    const enabled = await this.salesAutomation.isRuleEnabled(
      'automation_jetpack_sync_enabled',
      true,
    );
    if (!enabled) {
      this.logger.log('Jetpack CRM auto-sync disabled by automation_jetpack_sync_enabled');
      return null;
    }

    return this.jetpackCrm.importFromJetpack().catch((err) => {
      this.logger.warn(`Jetpack CRM auto-sync failed: ${err?.message}`);
      return null;
    });
  }

  /** Runs the full reminder sweep and returns a summary of dispatched items. */
  async run(): Promise<RunSummary> {
    const now = new Date();
    const windowDays = this.config.getOrThrow<number>('automation.reminderWindowDays');
    const staleLeadDays = this.config.getOrThrow<number>('automation.staleLeadDays');

    const salesSweeps = await this.salesAutomation.runSweeps().catch((err) => {
      this.logger.error('Sales automation sweeps failed', err?.stack);
      return { inactivityEscalations: 0, quoteFollowUps: 0 };
    });

    const jetpackSync = await this.syncJetpackContacts();

    const summary: RunSummary = {
      invoiceOverdue: await this.remindInvoicesOverdue(now),
      paymentReminders: await this.remindBookingPayments(now, windowDays),
      leadFollowUps: await this.remindLeads(now, staleLeadDays),
      inactivityEscalations: salesSweeps.inactivityEscalations,
      quoteFollowUps: salesSweeps.quoteFollowUps,
      jetpackSynced: (jetpackSync?.customersCreated ?? 0) + (jetpackSync?.leadsCreated ?? 0),
    };

    // Periodic Automated Summary Digest ("notify users from time to time")
    await this.mail.sendPeriodicDigestEmail(false).catch((err) => {
      this.logger.warn(`Periodic email digest check failed: ${err?.message}`);
    });

    this.logger.log(`Reminder sweep complete: ${JSON.stringify(summary)}`);
    await this.audit.record({
      action: AuditableAction.AUTOMATION_TRIGGERED,
      entityType: 'Automation',
      after: summary,
    });
    return summary;
  }

  // ---------------------------------------------------------------------------
  // Overdue invoices (finance)
  // ---------------------------------------------------------------------------
  private async remindInvoicesOverdue(now: Date): Promise<number> {
    const invoices = await this.prisma.invoice.findMany({
      where: {
        OR: [
          { status: InvoiceStatus.OVERDUE },
          {
            status: { in: [InvoiceStatus.ISSUED, InvoiceStatus.PARTIALLY_PAID] },
            dueDate: { lt: now },
          },
        ],
      },
      include: { customer: true },
    });
    const recipients = await this.financeUsers();
    let count = 0;
    const emailAlerts: string[] = [];
    for (const inv of invoices) {
      const title = `Invoice overdue`;
      const message = `Invoice ${inv.invoiceNumber} is overdue (${Number(inv.amount ?? 0).toFixed(2)} ${inv.currency}).`;
      const targets = this.uniqueIds([...recipients, inv.createdById]);
      let newlyDispatched = false;
      for (const uid of targets) {
        if (await this.shouldDispatch(uid, NotificationType.INVOICE_OVERDUE, 'INVOICE', inv.id)) {
          await this.notifications.dispatch({
            userId: uid,
            type: NotificationType.INVOICE_OVERDUE,
            title,
            message,
            entity: { type: 'INVOICE', id: inv.id },
            inAppOnly: true,
          });
          count++;
          newlyDispatched = true;
        }
      }
      if (newlyDispatched) {
        const custName = inv.customer
          ? `${inv.customer.firstName || ''} ${inv.customer.lastName || ''}`.trim()
          : 'Client';
        emailAlerts.push(`${inv.invoiceNumber} (${custName}) — ${Number(inv.amount ?? 0).toFixed(2)} ${inv.currency}`);
      }

      // Also trigger Telegram Overdue Alert
      const daysOverdue = inv.dueDate
        ? Math.max(1, Math.floor((now.getTime() - inv.dueDate.getTime()) / (24 * 60 * 60 * 1000)))
        : 1;
      const custName = inv.customer
        ? `${inv.customer.firstName || ''} ${inv.customer.lastName || ''}`.trim()
        : 'Client';
      await this.telegram
        .sendOverdueInvoiceAlert({
          invoiceNumber: inv.invoiceNumber,
          amount: `${Number(inv.amount ?? 0).toFixed(2)} ${inv.currency}`,
          dueDate: inv.dueDate ? inv.dueDate.toISOString().slice(0, 10) : 'Past Due',
          customerName: custName || 'Client',
          daysOverdue,
        })
        .catch((err) => {
          this.logger.debug(`Failed to send overdue invoice alert to Telegram: ${err?.message}`);
        });
    }
    if (emailAlerts.length > 0) {
      const mailCfg = await this.mail.getNotificationSettings().catch(() => null);
      if (!mailCfg?.digestEnabled) {
        await this.mail
          .sendAutomationEventEmail({
            category: 'AUTOMATION',
            subject: `${emailAlerts.length} Overdue Invoice Alert(s)`,
            heading: 'Overdue Invoices Require Attention',
            intro: 'The following invoices have passed their due date:',
            items: emailAlerts,
            actionText: 'Review Invoices in CRM →',
            actionPath: '/invoices',
          })
          .catch(() => {});
      }
    }
    return count;
  }

  // ---------------------------------------------------------------------------
  // Booking payment reminders (finance/agent) - upcoming due invoices
  // ---------------------------------------------------------------------------
  private async remindBookingPayments(now: Date, windowDays: number): Promise<number> {
    const end = this.addDays(now, windowDays);
    const bookings = await this.prisma.booking.findMany({
      where: {
        status: BookingStatus.CONFIRMED,
        invoices: {
          some: {
            status: {
              in: [InvoiceStatus.ISSUED, InvoiceStatus.PARTIALLY_PAID, InvoiceStatus.OVERDUE],
            },
            dueDate: { gte: now, lte: end },
          },
        },
      },
      include: { invoices: true },
    });

    const recipients = await this.financeUsers();
    let count = 0;
    for (const b of bookings) {
      const due = b.invoices.find(
        (i) => i.status !== InvoiceStatus.PAID && i.dueDate && i.dueDate >= now && i.dueDate <= end,
      );
      if (!due) continue;
      const title = `Payment due soon`;
      const message = `Booking ${b.bookingNumber}: invoice ${due.invoiceNumber} (${Number(due.amount ?? 0).toFixed(2)} ${due.currency}) is due by ${due.dueDate!.toISOString().slice(0, 10)}.`;
      const targets = this.uniqueIds([...recipients, b.createdById]);
      for (const uid of targets) {
        if (await this.shouldDispatch(uid, NotificationType.PAYMENT_REMINDER, 'BOOKING', b.id)) {
          await this.notifications.dispatch({
            userId: uid,
            type: NotificationType.PAYMENT_REMINDER,
            title,
            message,
            entity: { type: 'BOOKING', id: b.id },
            inAppOnly: true,
          });
          count++;
        }
      }
    }
    return count;
  }

  // ---------------------------------------------------------------------------
  // Stale lead follow-ups (assigned agent)
  // ---------------------------------------------------------------------------
  private async remindLeads(now: Date, staleLeadDays: number): Promise<number> {
    const cutoff = this.addDays(now, -staleLeadDays);
    const leads = await this.prisma.lead.findMany({
      where: {
        stage: { notIn: [LeadStage.WON, LeadStage.LOST] },
        OR: [{ lastContactAt: { lt: cutoff } }, { lastContactAt: null }],
      },
    });
    let count = 0;
    const staleItems: string[] = [];
    const agentUserIds: string[] = [];
    for (const l of leads) {
      if (!l.assignedUserId) continue;
      const title = `Lead needs follow-up`;
      const name = `${l.firstName ?? ''} ${l.lastName ?? ''}`.trim() || l.email || 'lead';
      const message = `${name} has not been contacted in ${staleLeadDays}+ days.`;
      if (
        await this.shouldDispatch(l.assignedUserId, NotificationType.LEAD_FOLLOW_UP, 'LEAD', l.id)
      ) {
        await this.notifications.dispatch({
          userId: l.assignedUserId,
          type: NotificationType.LEAD_FOLLOW_UP,
          title,
          message,
          entity: { type: 'LEAD', id: l.id },
          inAppOnly: true,
        });
        count++;
        staleItems.push(`${name} (${l.interestedTour || l.destination || 'General Inquiry'}) — ${staleLeadDays}+ days without contact`);
        agentUserIds.push(l.assignedUserId);
      }
    }
    if (staleItems.length > 0) {
      const mailCfg = await this.mail.getNotificationSettings().catch(() => null);
      if (!mailCfg?.digestEnabled) {
        const assignedUsers = await this.prisma.user.findMany({
          where: { id: { in: this.uniqueIds(agentUserIds) } },
          select: { email: true },
        });
        await this.mail
          .sendAutomationEventEmail({
            category: 'AUTOMATION',
            subject: `${staleItems.length} Lead(s) Need Follow-Up`,
            heading: 'Automated Lead Follow-Up Reminder',
            intro: `The following active leads have not been contacted in ${staleLeadDays}+ days:`,
            items: staleItems.slice(0, 15),
            actionText: 'Follow Up in Staff CRM →',
            actionPath: '/leads',
            extraStaffEmails: assignedUsers.map((u) => u.email),
          })
          .catch(() => {});
      }
    }
    return count;
  }

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------
  private async shouldDispatch(
    userId: string,
    type: NotificationType,
    entityType: string,
    entityId: string,
  ): Promise<boolean> {
    return !(await this.notifications.hasOpenReminder(userId, type, {
      type: entityType,
      id: entityId,
    }));
  }

  private async opsUsers(): Promise<string[]> {
    return this.usersForRoles(OPERATIONS_ROLES);
  }

  private async financeUsers(): Promise<string[]> {
    return this.usersForRoles(FINANCE_ROLES);
  }

  private async usersForRoles(roleNames: string[]): Promise<string[]> {
    const users = await this.prisma.user.findMany({
      where: {
        status: UserStatus.ACTIVE,
        roles: { some: { role: { name: { in: roleNames } } } },
      },
      select: { id: true },
    });
    if (users.length === 0) {
      const activeUsers = await this.prisma.user.findMany({
        where: { status: UserStatus.ACTIVE },
        select: { id: true },
        take: 5,
      });
      return activeUsers.map((u) => u.id);
    }
    return users.map((u) => u.id);
  }

  private addDays(date: Date, days: number): Date {
    const d = new Date(date);
    d.setDate(d.getDate() + days);
    return d;
  }

  private dayDiff(a: Date, b: Date): number {
    return Math.max(1, Math.ceil((b.getTime() - a.getTime()) / 86400000));
  }

  private uniqueIds(ids: Array<string | null | undefined>): string[] {
    return Array.from(new Set(ids.filter((x): x is string => Boolean(x))));
  }
}
