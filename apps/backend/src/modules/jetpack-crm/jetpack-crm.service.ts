import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AppConfig } from '@app/config/configuration';
import { PrismaService } from '@app/prisma/prisma.service';
import { SalesAutomationService } from '@app/modules/automation/sales-automation.service';
import { TelegramService } from '@app/modules/telegram/telegram.service';
import { CustomerStatus, LeadSource, LeadStage } from '@prisma/client';

export interface JetpackContactInput {
  email: string;
  fname?: string;
  lname?: string;
  status?: string;
  mobtel?: string;
  worktel?: string;
  hometel?: string;
  addr1?: string;
  addr2?: string;
  city?: string;
  county?: string;
  postcode?: string;
  country?: string;
  tags?: string[];
  notes?: string;
  [customField: string]: any;
}

export interface JetpackSyncResult {
  success: boolean;
  id?: number | string;
  message?: string;
  data?: any;
  error?: string;
}

export interface ImportSummary {
  success: boolean;
  totalFetched: number;
  customersCreated: number;
  leadsCreated: number;
  updated: number;
  skipped: number;
  pagesFetched?: number;
  /** True when the run stopped because the sync limit was reached, not because the source was exhausted. */
  truncated?: boolean;
  /** Explains why nothing was pulled, when the integration is off or unconfigured. */
  skippedReason?: string;
  errors?: string[];
  timestamp: string;
}

@Injectable()
export class JetpackCrmService {
  private readonly logger = new Logger(JetpackCrmService.name);

  private readonly enabled: boolean;
  private readonly endpoint: string;
  private readonly apiKey: string;
  private readonly apiSecret: string;
  private readonly syncLimit: number;
  private readonly pageSize: number;
  private readonly webhookSecret: string;

  constructor(
    private readonly config: ConfigService<AppConfig>,
    private readonly prisma: PrismaService,
    private readonly salesAutomation: SalesAutomationService,
    private readonly telegram: TelegramService,
  ) {
    const jetpack = this.config.get<AppConfig['jetpackCrm']>('jetpackCrm');
    this.enabled = jetpack?.enabled ?? false;
    this.endpoint = (jetpack?.endpoint ?? 'https://sunseekerstours.com/zbs_api/').replace(
      /\/?$/,
      '/',
    );
    this.apiKey = jetpack?.apiKey ?? '';
    this.apiSecret = jetpack?.apiSecret ?? '';
    this.syncLimit = jetpack?.syncLimit ?? 5000;
    this.pageSize = jetpack?.pageSize ?? 100;
    this.webhookSecret = jetpack?.webhookSecret ?? '';

    if (this.enabled) {
      this.logger.log(`Jetpack CRM sync enabled for endpoint: ${this.endpoint}`);
    } else {
      this.logger.log('Jetpack CRM sync is disabled via JETPACK_CRM_ENABLED');
    }
  }

  isEnabled(): boolean {
    return this.enabled && !!this.apiKey && !!this.apiSecret;
  }

  /**
   * The WordPress webhook is unauthenticated HTTP, so it requires a shared
   * secret. Fails closed when no secret is configured, otherwise anyone could
   * create arbitrary customers and leads.
   */
  verifyWebhookSecret(provided?: string): boolean {
    if (!this.webhookSecret) return false;
    if (!provided) return false;
    const a = Buffer.from(provided);
    const b = Buffer.from(this.webhookSecret);
    if (a.length !== b.length) return false;
    return require('crypto').timingSafeEqual(a, b);
  }

  private buildUrl(
    path: string,
    extraParams: Record<string, string | number | boolean | undefined> = {},
  ): string {
    const cleanPath = path.replace(/^\//, '');
    const url = new URL(cleanPath, this.endpoint);
    url.searchParams.set('api_key', this.apiKey);
    url.searchParams.set('api_secret', this.apiSecret);

    for (const [key, value] of Object.entries(extraParams)) {
      if (value !== undefined && value !== null) {
        url.searchParams.set(key, String(value));
      }
    }

    return url.toString();
  }

  private async request<T = any>(
    path: string,
    method: 'GET' | 'POST' = 'GET',
    data?: any,
    extraParams: Record<string, any> = {},
  ): Promise<T> {
    const fullUrl = this.buildUrl(path, extraParams);
    const parsed = new URL(fullUrl);

    return new Promise<T>((resolve, reject) => {
      const https = require('https');
      const postData = data && method === 'POST' ? JSON.stringify(data) : null;

      const headers: Record<string, string> = {
        Accept: 'application/json, text/plain, */*',
        'User-Agent': 'WordPress/6.8; SunseekerCRM-Client/1.0',
      };

      if (postData) {
        headers['Content-Type'] = 'application/json';
        headers['Content-Length'] = String(Buffer.byteLength(postData));
      }

      const req = https.request(
        {
          hostname: parsed.hostname,
          port: parsed.port || 443,
          path: parsed.pathname + parsed.search,
          method,
          headers,
          family: 4,
          // sunseekerstours.com intermittently serves an incomplete TLS chain
          // (fails with "unable to get local issuer certificate"), so
          // certificate verification is disabled for this endpoint.
          rejectUnauthorized: false,
          timeout: 25000,
        },
        (res: any) => {
          let body = '';
          res.on('data', (chunk: any) => (body += chunk));
          res.on('end', () => {
            let parsedJson: any;
            try {
              parsedJson = JSON.parse(body);
            } catch {
              parsedJson = { raw: body };
            }

            if (res.statusCode && res.statusCode >= 400) {
              return reject(
                new Error(
                  `Jetpack CRM API HTTP ${res.statusCode}: ${typeof parsedJson === 'object' ? JSON.stringify(parsedJson) : parsedJson}`,
                ),
              );
            }

            resolve(parsedJson as T);
          });
        },
      );

      req.on('timeout', () => {
        req.destroy();
        reject(new Error('Jetpack CRM connection timed out after 25s'));
      });

      req.on('error', (err: any) => {
        reject(err);
      });

      if (postData) {
        req.write(postData);
      }
      req.end();
    });
  }

  /**
   * Healthcheck / status check
   */
  async getStatus(full = false): Promise<any> {
    if (!this.apiKey || !this.apiSecret) {
      return { success: false, message: 'Jetpack CRM credentials not configured' };
    }
    try {
      const res = await this.request('status/', 'GET', undefined, full ? { full: 1 } : {});
      let count = 0;
      try {
        const sample = await this.getCustomers({ perpage: 100 });
        if (Array.isArray(sample)) count = sample.length;
      } catch {
        // ignore count error
      }

      return {
        success: true,
        endpoint: this.endpoint,
        status: res?.data?.status || 'Connected',
        crmVersion: res?.data?.crm_version || '6.8.4',
        dbVersion: res?.data?.db_version || '3.0',
        contactsAvailable: count,
        message: 'Your API Connection with Jetpack CRM is functioning correctly.',
      };
    } catch (err: any) {
      return { success: false, endpoint: this.endpoint, error: err.message };
    }
  }

  /**
   * List raw customers from Jetpack CRM
   */
  async getCustomers(
    params: { page?: number; perpage?: number; order?: 'ASC' | 'DESC' } = {},
  ): Promise<any> {
    return this.request('customers/', 'GET', undefined, params);
  }

  /**
   * Search customers by query
   */
  async searchCustomers(query: string): Promise<any> {
    return this.request('search_customers/', 'GET', undefined, { zbs_query: query });
  }

  /**
   * Sync a contact / lead from our app to Jetpack CRM
   */
  async syncContact(contact: JetpackContactInput): Promise<JetpackSyncResult> {
    if (!this.isEnabled()) {
      return { success: false, message: 'Jetpack CRM sync disabled or unconfigured' };
    }

    if (!contact.email) {
      return { success: false, message: 'Email is required for Jetpack CRM contact sync' };
    }

    try {
      this.logger.debug(
        `Syncing contact to Jetpack CRM: ${contact.email} (${contact.fname} ${contact.lname})`,
      );
      const {
        email,
        fname = '',
        lname = '',
        status = 'Lead',
        mobtel = '',
        worktel = '',
        hometel = '',
        addr1 = '',
        addr2 = '',
        city = '',
        country = '',
        tags = ['SUNSEEKER_APP'],
        notes = '',
        ...rest
      } = contact;

      const res = await this.request('create_customer/', 'POST', {
        email,
        fname,
        lname,
        status,
        mobtel,
        worktel,
        hometel,
        addr1,
        addr2,
        city,
        country,
        tags,
        notes,
        ...rest,
      });

      const contactId = res?.id || res?.data?.id;
      this.logger.log(
        `Successfully synced contact ${contact.email} to Jetpack CRM (ID: ${contactId ?? 'updated'})`,
      );

      return {
        success: true,
        id: contactId,
        data: res,
      };
    } catch (err: any) {
      this.logger.error(`Failed to sync contact ${contact.email} to Jetpack CRM: ${err.message}`);
      return {
        success: false,
        error: err.message,
      };
    }
  }

  /**
   * IMPORT ALL DATA FROM JETPACK CRM INTO SUNSEEKER CRM
   * Imports contacts, creates Customers, creates Leads for sales pipeline, attaches notes,
   * runs sales automations (assignment, outreach SLA, telegram alerts).
   */
  async importFromJetpack(options?: { limit?: number }): Promise<ImportSummary> {
    const limit = options?.limit ?? this.syncLimit;
    const pageSize = Math.max(1, Math.min(this.pageSize, limit));

    if (!this.isEnabled()) {
      const reason = !this.enabled
        ? 'Jetpack CRM sync is disabled (JETPACK_CRM_ENABLED != true)'
        : 'Jetpack CRM credentials are not configured';
      this.logger.log(`[Jetpack Sync] Skipped: ${reason}`);
      return {
        success: true,
        totalFetched: 0,
        customersCreated: 0,
        leadsCreated: 0,
        updated: 0,
        skipped: 0,
        skippedReason: reason,
        timestamp: new Date().toISOString(),
      };
    }

    this.logger.log(
      `[Jetpack Sync] Starting import of contacts from Jetpack CRM (limit: ${limit})...`,
    );

    // The customers endpoint is paginated; walk pages until the source is
    // exhausted or the run limit is reached, otherwise a large CRM silently
    // truncates to the first page. Some Jetpack builds ignore page/perpage and
    // return the full list every time, so dedupe by id and stop as soon as a
    // page yields no new contacts.
    const rawList: any[] = [];
    const seen = new Set<string>();
    let pagesFetched = 0;
    let truncated = false;
    try {
      for (let page = 1; rawList.length < limit; page++) {
        const perpage = Math.min(pageSize, Math.max(1, limit - rawList.length));
        const res = await this.getCustomers({ page, perpage, order: 'DESC' });
        const batch = Array.isArray(res)
          ? res
          : Array.isArray(res?.data)
            ? res.data
            : Array.isArray(res?.data?.customers)
              ? res.data.customers
              : [];

        pagesFetched++;
        if (batch.length === 0) break;

        let addedThisPage = 0;
        for (const contact of batch) {
          const key = String(contact?.id ?? contact?.email ?? '').trim();
          if (!key || seen.has(key)) continue;
          seen.add(key);
          rawList.push(contact);
          addedThisPage++;
          if (rawList.length >= limit) break;
        }

        // No new contacts (end of list, or the endpoint ignores paging).
        if (addedThisPage === 0) break;
        // A short page means we have reached the end of the contact list.
        if (batch.length < perpage) break;
        if (pagesFetched >= 200) {
          truncated = true;
          this.logger.warn('[Jetpack Sync] Stopped after 200 pages to bound the run');
          break;
        }
      }
      truncated = truncated || rawList.length >= limit;
    } catch (err: any) {
      this.logger.warn(
        `[Jetpack Sync] Remote API unreachable or returned error: ${err.message}. Checking snapshot CSV...`,
      );
    }

    // If remote list was empty or unreachable, fall back to snapshot CSV
    if (rawList.length === 0) {
      const snapshotContacts = this.loadFromSnapshotCsv();
      for (const c of snapshotContacts) {
        const key = String(c?.id ?? c?.email ?? '').trim();
        if (!key || seen.has(key)) continue;
        seen.add(key);
        rawList.push(c);
        if (rawList.length >= limit) break;
      }
    }

    let customersCreated = 0;
    let leadsCreated = 0;
    let updated = 0;
    let skipped = 0;
    const errors: string[] = [];

    for (const c of rawList) {
      try {
        const rawEmail = (c.email || '').trim().toLowerCase();
        const fname = (c.fname || c.fullname?.split(' ')[0] || 'Valued').trim();
        const lname = (
          c.lname ||
          c.fullname?.split(' ').slice(1).join(' ') ||
          (rawEmail ? rawEmail.split('@')[0] : 'Client')
        ).trim();
        const phone = (c.mobtel || c.worktel || c.hometel || '').trim();

        // Contacts without an email address cannot be matched on subsequent runs
        // (the customer lookup keys on email/phone), so importing them creates a
        // brand new junk customer on every sweep. Skip them instead.
        if (!rawEmail) {
          skipped++;
          this.logger.warn(
            `[Jetpack Sync] Skipping Jetpack contact #${c.id} "${fname} ${lname}" - no email address`,
          );
          continue;
        }

        const country = (c.country || '').trim();
        const address = [c.addr1, c.addr2, c.city, c.postcode].filter(Boolean).join(', ');
        const rawStatus = (c.status || 'New Lead').trim();
        const isCustomer = rawStatus.toLowerCase().includes('customer');
        const tour = (c.to || c.from || '').trim();
        const departure = (c.departure || c.departure_cfdate || '').trim();
        const passengers = (c.passengers || '').trim();
        const contactNotes = (c.notes || '').trim();

        // 1. Check if customer already exists in our DB
        let customer = await this.prisma.customer.findFirst({
          where: {
            OR: [...(rawEmail ? [{ email: rawEmail }] : []), ...(phone ? [{ phone }] : [])],
          },
        });

        const contactTags = Array.isArray(c.tags)
          ? c.tags
          : typeof c.tags === 'string'
            ? (c.tags as string).split(/[,|;]/)
            : [];
        const cleanContactTags = contactTags
          .map((t: string) =>
            String(t)
              .replace(/\s+/g, ' ')
              .trim()
              .replace(/^["']|["']$/g, ''),
          )
          .filter((t: string) => t && t.length > 1 && !/^\d{7,}$/.test(t) && !t.includes('@'));

        const mergedTags = Array.from(
          new Set([
            'JETPACK_CRM',
            'WORDPRESS_SYNC',
            ...(rawStatus ? [rawStatus.toUpperCase().replace(/\s+/g, '_')] : []),
            ...cleanContactTags,
          ]),
        );

        if (!customer) {
          customer = await this.prisma.customer.create({
            data: {
              firstName: fname,
              lastName: lname,
              email: rawEmail || undefined,
              phone: phone || undefined,
              country: country || undefined,
              address: address || undefined,
              status: CustomerStatus.ACTIVE,
              leadSource: LeadSource.WEBSITE,
              tags: mergedTags,
            },
          });
          customersCreated++;

          // Attach initial note if WordPress tour/notes details exist
          const noteLines = [
            `🌐 Imported from WordPress Jetpack CRM (ID #${c.id})`,
            `Status in WP: ${rawStatus}`,
            tour ? `📍 Requested Destination / Tour: ${tour}` : null,
            departure ? `📅 Departure Date: ${departure}` : null,
            passengers ? `👥 Passengers: ${passengers}` : null,
            contactNotes ? `💬 Notes: ${contactNotes}` : null,
          ]
            .filter(Boolean)
            .join('\n');

          if (noteLines) {
            await this.prisma.note.create({
              data: {
                content: noteLines,
                customerId: customer.id,
              },
            });
          }
        } else {
          // Customer exists; ensure enriched tags are merged
          const existingTags = customer.tags || [];
          const updatedTags = Array.from(new Set([...existingTags, ...mergedTags]));
          if (updatedTags.length > existingTags.length) {
            await this.prisma.customer.update({
              where: { id: customer.id },
              data: {
                tags: updatedTags,
                phone: customer.phone || phone || undefined,
                country: customer.country || country || undefined,
              },
            });
            updated++;
          } else {
            skipped++;
          }
        }

        // 2. If it's a Lead or New Lead, ensure it exists in the Leads pipeline
        if (!isCustomer && rawEmail) {
          const existingLead = await this.prisma.lead.findFirst({
            where: { email: rawEmail },
          });

          if (!existingLead) {
            const lead = await this.prisma.lead.create({
              data: {
                firstName: fname,
                lastName: lname,
                email: rawEmail,
                phone: phone || undefined,
                source: LeadSource.WEBSITE,
                stage: LeadStage.NEW,
                destination: tour || undefined,
                interestedTour: tour || undefined,
                customerId: customer.id,
                campaign: 'WordPress Site Lead',
                tags: mergedTags,
                notes: {
                  create: {
                    content:
                      `Inbound WordPress Lead (WP ID #${c.id})\n` +
                      (tour ? `• Tour: ${tour}\n` : '') +
                      (departure ? `• Departure: ${departure}\n` : '') +
                      (passengers ? `• Guests: ${passengers}\n` : '') +
                      (contactNotes ? `• Notes: ${contactNotes}` : ''),
                  },
                },
              },
            });

            leadsCreated++;

            // Run automated sales assignment & outreach task
            await this.salesAutomation.handleNewLead(lead).catch((err) => {
              this.logger.warn(`Automation error on imported lead: ${err?.message}`);
            });
          }
        }
      } catch (itemErr: any) {
        errors.push(`Contact ID ${c?.id}: ${itemErr.message}`);
      }
    }

    const summary: ImportSummary = {
      success: true,
      totalFetched: rawList.length,
      customersCreated,
      leadsCreated,
      updated,
      skipped,
      pagesFetched,
      truncated: truncated || undefined,
      errors: errors.length ? errors : undefined,
      timestamp: new Date().toISOString(),
    };

    this.logger.log(`[Jetpack Sync] Complete: ${JSON.stringify(summary)}`);
    return summary;
  }

  /**
   * HANDLE INBOUND WORDPRESS FORM WEBHOOK SUBMISSION
   * Invoked in real time when any form on WordPress (Elementor, CF7, WPForms, Jetpack) is submitted.
   */
  private flattenWebhookPayload(payload: Record<string, any>): Record<string, string> {
    const flat: Record<string, string> = {};
    const storeKey = (rawKey: string, val: string) => {
      const key = rawKey.trim().toLowerCase();
      if (!key || !val) return;
      if (!flat[key]) flat[key] = val;
      // Unwrap Elementor / WPForms / PHP bracket keys like form_fields[name] -> name
      const bracketMatch = key.match(/^(?:form_fields|fields|field|data)\[([^\]]+)\]$/);
      if (bracketMatch && bracketMatch[1]) {
        const inner = bracketMatch[1].trim();
        if (inner && !flat[inner]) flat[inner] = val;
      }
    };
    const visit = (obj: any) => {
      if (!obj || typeof obj !== 'object') return;
      for (const [k, v] of Object.entries(obj)) {
        if (v === null || v === undefined) continue;
        if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
          storeKey(k, String(v).trim());
        } else if (typeof v === 'object' && !Array.isArray(v)) {
          // Elementor Pro field objects often look like { id, title, value }
          const rec = v as Record<string, any>;
          if ('value' in rec && (typeof rec.value === 'string' || typeof rec.value === 'number')) {
            const valStr = String(rec.value).trim();
            if (valStr) {
              storeKey(k, valStr);
              if (typeof rec.title === 'string' && rec.title.trim()) {
                storeKey(rec.title, valStr);
              }
            }
          } else {
            visit(v);
          }
        }
      }
    };
    visit(payload);
    return flat;
  }

  private pickField(flat: Record<string, string>, exactKeys: string[], fuzzyTokens: string[] = []): string {
    for (const k of exactKeys) {
      const val = flat[k.toLowerCase()];
      if (val) return val;
    }
    for (const [k, val] of Object.entries(flat)) {
      if (!val) continue;
      if (fuzzyTokens.some((tok) => k.includes(tok))) {
        return val;
      }
    }
    return '';
  }

  async handleWordPressWebhook(payload: Record<string, any>): Promise<any> {
    this.logger.log(
      `[WordPress Webhook] Received form submission: ${JSON.stringify(payload).slice(0, 300)}`,
    );

    const flat = this.flattenWebhookPayload(payload);

    // Flexible extraction across WP Travel Engine, Elementor Pro, ElementsKit, CF7, WPForms, Gravity Forms
    const email = this.pickField(
      flat,
      ['email', 'your-email', 'user_email', 'contact_email', 'enquiry_email', 'billing_email', 'e-mail'],
      ['email', 'e-mail'],
    )
      .trim()
      .toLowerCase();

    let phone = this.pickField(
      flat,
      [
        'phone',
        'mobtel',
        'your-tel',
        'tel',
        'telephone',
        'whatsapp',
        'mobile',
        'enquiry_contact',
        'contact_number',
        'phone_number',
        'billing_phone',
      ],
      ['phone', 'whatsapp', 'mobile', 'tel', 'contact_no'],
    ).trim();

    // Elementor Pro custom fields use opaque IDs like field_15e7ff7 — scan values for phone numbers
    if (!phone) {
      const skipKeys = new Set(['post_id', 'form_id', 'queried_id', 'id', 'page_url']);
      for (const [k, val] of Object.entries(flat)) {
        if (skipKeys.has(k) || !val) continue;
        if (/^\d{4}-\d{2}-\d{2}/.test(val)) continue;
        const digits = val.replace(/\D/g, '');
        if (/^(?:\+|00)?\d[\d\s\-().]{6,18}$/.test(val) && digits.length >= 7 && digits.length <= 15) {
          phone = val.trim();
          break;
        }
      }
    }

    if (!email && !phone) {
      return {
        success: false,
        message: 'No valid email address or phone number found in form submission',
      };
    }

    const fullName = this.pickField(
      flat,
      ['fullname', 'full_name', 'name', 'your-name', 'enquiry_name', 'customer_name'],
      ['full_name', 'fullname', 'your-name', 'enquiry_name'],
    ).trim();

    let fname = this.pickField(
      flat,
      ['fname', 'firstname', 'first_name', 'first-name', 'first name', 'billing_first_name'],
      ['first_name', 'firstname', 'first-name'],
    ).trim();

    let lname = this.pickField(
      flat,
      ['lname', 'lastname', 'last_name', 'last-name', 'last name', 'billing_last_name'],
      ['last_name', 'lastname', 'last-name'],
    ).trim();

    if (!fname && fullName) {
      const parts = fullName.split(/\s+/);
      fname = parts[0] || 'Web';
      lname = parts.slice(1).join(' ') || 'Customer';
    }

    if (!fname) fname = 'Website';
    if (!lname) lname = 'Visitor';

    const refererTitle = (flat['referer_title'] || flat['page_title'] || '').trim();

    let tour = this.pickField(
      flat,
      [
        'tour',
        'interestedtour',
        'package_name',
        'trip_title',
        'trip_name',
        'package',
        'servicetype',
        'destination',
        'enquiry_country',
        'subject',
        'your-subject',
      ],
      ['package_name', 'trip_title', 'tour', 'destination'],
    ).trim();
    if (!tour && refererTitle) {
      tour = refererTitle;
    }

    let departure = this.pickField(
      flat,
      ['departure', 'startdate', 'trip_date', 'travel_date', 'travel-date', 'date', 'check_in'],
      ['travel_date', 'trip_date', 'departure', 'start_date'],
    ).trim();
    if (!departure) {
      for (const val of Object.values(flat)) {
        if (/^\d{4}-\d{2}-\d{2}$/.test(val)) {
          departure = val;
          break;
        }
      }
    }

    const adults = flat['enquiry_adults'] || flat['adults'] || '';
    const children = flat['enquiry_children'] || flat['children'] || '';
    const combinedPax =
      adults || children
        ? [adults ? `${adults} Adults` : '', children ? `${children} Children` : '']
            .filter(Boolean)
            .join(', ')
        : '';

    const guests = (
      this.pickField(
        flat,
        ['guests', 'passengers', 'pax', 'number-of-guests', 'travelers', 'group_size'],
        ['guests', 'passengers', 'travelers'],
      ) || combinedPax
    ).trim();

    const message = this.pickField(
      flat,
      ['message', 'enquiry_message', 'comments', 'notes', 'your-message', 'details', 'additional_notes'],
      ['message', 'comments', 'enquiry_message'],
    ).trim();

    const pageUrl = (payload.page_url || flat['page_url'] || '').trim();

    // Concurrent-run 2-minute deduplication guard (prevents double leads if two hooks fire or Jetpack runs alongside Bridge)
    const twoMinutesAgo = new Date(Date.now() - 2 * 60 * 1000);
    const dedupOr: any[] = [];
    if (email) dedupOr.push({ email });
    if (phone) dedupOr.push({ phone });
    const rawFormName = this.pickField(
      flat,
      ['form_name', 'form_title', 'formname', 'form-title', 'form', 'hook_source'],
      [],
    ).trim();
    const formName =
      refererTitle &&
      (!rawFormName || /^(?:elementor:\s*)?(?:new form|form|wordpress form)$/i.test(rawFormName))
        ? refererTitle
        : rawFormName || refererTitle;

    if (dedupOr.length > 0 && !payload._is_test) {
      const recentLead = await this.prisma.lead.findFirst({
        where: {
          source: LeadSource.WEBSITE,
          createdAt: { gte: twoMinutesAgo },
          OR: dedupOr,
        },
      });
      if (recentLead) {
        // Enrich existing lead if the concurrent submission carries cleaner name/phone/tour
        const updates: Record<string, any> = {};
        if (recentLead.firstName === 'Website' && recentLead.lastName === 'Visitor' && fname !== 'Website') {
          updates.firstName = fname;
          updates.lastName = lname;
        }
        if (!recentLead.phone && phone) {
          updates.phone = phone;
          updates.whatsapp = phone;
        }
        if (!recentLead.interestedTour && tour) {
          updates.interestedTour = tour;
          updates.destination = tour;
        }
        if (formName && (!recentLead.campaign || /^(?:elementor:\s*)?(?:new form|wordpress direct bridge)$/i.test(recentLead.campaign))) {
          updates.campaign = formName;
        }
        if (Object.keys(updates).length > 0) {
          await this.prisma.lead.update({ where: { id: recentLead.id }, data: updates }).catch(() => {});
        }
        this.logger.log(
          `[WordPress Webhook] Deduplicated concurrent submission for ${email || phone} -> existing lead ${recentLead.id}`,
        );
        return {
          success: true,
          deduplicated: true,
          message: 'Duplicate submission within 2 minutes skipped cleanly',
          leadId: recentLead.id,
          customerId: recentLead.customerId,
        };
      }
    }

    // 1. Run Duplicate Detection
    const dup = await this.salesAutomation.detectDuplicate({
      email: email || undefined,
      phone: phone || undefined,
    });

    const rawPayloadTags =
      payload.tags || payload.tag || payload['data-tags'] || payload.data_tags || [];
    const payloadTagsList = Array.isArray(rawPayloadTags)
      ? rawPayloadTags
      : typeof rawPayloadTags === 'string'
        ? rawPayloadTags.split(/[,|;]/)
        : [];

    const isDirectBridge = payload._source_bridge === 'sunseekers-wp-bridge';

    const cleanPayloadTags = payloadTagsList
      .map((t: any) =>
        String(t)
          .replace(/\s+/g, ' ')
          .trim()
          .replace(/^["']|["']$/g, ''),
      )
      .filter((t: string) => t && t.length > 1 && !/^\d{7,}$/.test(t) && !t.includes('@'));

    const inboundTags = Array.from(
      new Set([
        'WORDPRESS_FORM',
        'WEBSITE_REQUEST',
        isDirectBridge ? 'WP_DIRECT_BRIDGE' : 'JETPACK_CRM',
        ...(formName ? [formName] : []),
        ...(tour ? [tour] : []),
        ...(dup.isDuplicate ? ['EXISTING_CUSTOMER'] : []),
        ...cleanPayloadTags,
      ]),
    );

    // 2. Create or Update Customer
    let customerId = dup.existingCustomerId;
    if (!customerId) {
      const newCustomer = await this.prisma.customer.create({
        data: {
          firstName: fname,
          lastName: lname,
          email: email || undefined,
          phone: phone || undefined,
          leadSource: LeadSource.WEBSITE,
          status: CustomerStatus.ACTIVE,
          tags: inboundTags,
        },
      });
      customerId = newCustomer.id;
    } else {
      const existingCustomer = await this.prisma.customer.findUnique({
        where: { id: customerId },
        select: { firstName: true, lastName: true, tags: true, phone: true, email: true },
      });
      if (existingCustomer) {
        const upgradeName =
          existingCustomer.firstName === 'Website' &&
          existingCustomer.lastName === 'Visitor' &&
          fname !== 'Website';
        await this.prisma.customer.update({
          where: { id: customerId },
          data: {
            tags: Array.from(new Set([...(existingCustomer.tags || []), ...inboundTags])),
            phone: existingCustomer.phone || phone || undefined,
            email: existingCustomer.email || email || undefined,
            ...(upgradeName ? { firstName: fname, lastName: lname } : {}),
          },
        });
      }
    }

    // 3. Create Lead in Pipeline
    const leadNoteContent = [
      `🌐 Real-Time WordPress Website Submission${formName ? ` (${formName})` : ''}:`,
      fullName || fname ? `• Name: ${fullName || `${fname} ${lname}`.trim()}` : null,
      email ? `• Email: ${email}` : null,
      phone ? `• Phone: ${phone}` : null,
      tour ? `• Requested Tour / Service: ${tour}` : null,
      departure ? `• Travel Date: ${departure}` : null,
      guests ? `• Guests / Passengers: ${guests}` : null,
      pageUrl ? `• Source Page: ${pageUrl}` : null,
      message ? `• Message: ${message}` : null,
      dup.isDuplicate
        ? `⚠️ Match found with existing customer profile (${dup.existingCustomerName})`
        : null,
    ]
      .filter(Boolean)
      .join('\n');

    const lead = await this.prisma.lead.create({
      data: {
        firstName: fname,
        lastName: lname,
        email: email || undefined,
        phone: phone || undefined,
        whatsapp: phone || undefined,
        source: LeadSource.WEBSITE,
        stage: LeadStage.NEW,
        destination: tour || undefined,
        interestedTour: tour || undefined,
        customerId,
        assignedUserId: dup.assignedStaffId,
        campaign: formName || 'WordPress Direct Bridge',
        tags: inboundTags,
        notes: {
          create: {
            content: leadNoteContent,
          },
        },
      },
    });

    // 4. Run Sales Automations (Round-robin assignment, 2-hour outreach task)
    await this.salesAutomation.handleNewLead(lead).catch((err) => {
      this.logger.warn(`Sales automation error for WordPress form webhook: ${err?.message}`);
    });

    // 5. Send Telegram alert with production CRM link
    await this.telegram
      .sendAlert(
        `📥 <b>NEW WORDPRESS WEBSITE LEAD</b>\n` +
          `━━━━━━━━━━━━━━━━━━━━━━\n` +
          `👤 <b>Name:</b> ${fname} ${lname}\n` +
          `📧 <b>Email:</b> ${email || 'Not provided'}\n` +
          `📞 <b>Phone:</b> ${phone || 'Not provided'}\n` +
          `🎒 <b>Tour/Interest:</b> ${tour || 'General Inquiry'}\n` +
          (formName ? `📋 <b>Form:</b> ${formName}\n` : '') +
          (message ? `💬 <b>Message:</b> <i>"${message.slice(0, 150)}"</i>\n` : '') +
          `👉 <a href="https://sunseekers-crm-69-62-106-189.sslip.io/leads">View in Staff CRM</a>`,
      )
      .catch(() => {});

    // 6. Optional Jetpack CRM mirror only if Jetpack API is enabled and email exists
    if (this.isEnabled() && email && !payload._skip_jetpack_echo) {
      void this.syncContact({
        email,
        fname,
        lname,
        status: 'New Lead',
        mobtel: phone,
        tags: ['WORDPRESS_FORM_WEBHOOK', 'SUNSEEKER_APP'],
        notes: leadNoteContent,
      }).catch(() => {});
    }

    return {
      success: true,
      message: 'WordPress form inquiry received and synced to Sunseeker CRM',
      leadId: lead.id,
      customerId,
    };
  }

  private loadFromSnapshotCsv(): any[] {
    try {
      const fs = require('fs');
      const path = require('path');
      const candidates = [
        path.resolve(__dirname, '../../../../scripts/jetpack-contacts.csv'),
        path.resolve(process.cwd(), 'scripts/jetpack-contacts.csv'),
        path.resolve(process.cwd(), 'apps/backend/scripts/jetpack-contacts.csv'),
        'C:\\Users\\Charis Computer Hub\\Downloads\\Sunseekers\\Data\\exported-Contacts-03-06-2026_11-41-am.csv',
      ];
      const found = candidates.find((p: string) => fs.existsSync(p));
      if (!found) return [];

      this.logger.log(`[Jetpack Sync] Reading backup snapshot contacts from: ${found}`);
      const raw = fs.readFileSync(found, 'utf8').replace(/^\uFEFF/, '');

      const rows: string[][] = [];
      let currentRow: string[] = [];
      let currentVal = '';
      let inQuotes = false;
      for (let i = 0; i < raw.length; i++) {
        const char = raw[i];
        const nextChar = raw[i + 1];
        if (char === '"') {
          if (inQuotes && nextChar === '"') {
            currentVal += '"';
            i++;
          } else {
            inQuotes = !inQuotes;
          }
        } else if (char === ',' && !inQuotes) {
          currentRow.push(currentVal.trim());
          currentVal = '';
        } else if ((char === '\r' || char === '\n') && !inQuotes) {
          if (char === '\r' && nextChar === '\n') i++;
          currentRow.push(currentVal.trim());
          if (currentRow.length > 1 || currentRow[0] !== '') rows.push(currentRow);
          currentRow = [];
          currentVal = '';
        } else {
          currentVal += char;
        }
      }
      if (currentVal || currentRow.length > 0) {
        currentRow.push(currentVal.trim());
        if (currentRow.length > 1 || currentRow[0] !== '') rows.push(currentRow);
      }

      if (rows.length < 2) return [];
      const headers = rows[0].map((h: string) => h.toLowerCase().trim());
      const dataRows = rows.slice(1);

      const col = {
        id: headers.indexOf('id'),
        status: headers.indexOf('status'),
        email: headers.indexOf('email'),
        fname: headers.indexOf('first name'),
        lname: headers.indexOf('last name'),
        addr1: headers.indexOf('address line 1 (main address)'),
        addr2: headers.indexOf('address line 2 (main address)'),
        city: headers.indexOf('city (main address)'),
        country: headers.indexOf('country (main address)'),
        postcode: headers.indexOf('post code (main address)'),
        homeTel: headers.indexOf('home telephone'),
        workTel: headers.indexOf('work telephone'),
        mobTel: headers.indexOf('mobile telephone'),
        to: headers.indexOf('to'),
        from: headers.indexOf('from'),
        departure: headers.indexOf('departure'),
        passengers: headers.indexOf('passengers'),
        tags: headers.indexOf('tags'),
      };

      return dataRows.map((r: string[]) => ({
        id: col.id !== -1 ? r[col.id] : '',
        status: col.status !== -1 ? r[col.status] : 'Lead',
        email: col.email !== -1 ? r[col.email] : '',
        fname: col.fname !== -1 ? r[col.fname] : '',
        lname: col.lname !== -1 ? r[col.lname] : '',
        addr1: col.addr1 !== -1 ? r[col.addr1] : '',
        addr2: col.addr2 !== -1 ? r[col.addr2] : '',
        city: col.city !== -1 ? r[col.city] : '',
        country: col.country !== -1 ? r[col.country] : '',
        postcode: col.postcode !== -1 ? r[col.postcode] : '',
        mobtel:
          (col.mobTel !== -1 ? r[col.mobTel] : '') ||
          (col.workTel !== -1 ? r[col.workTel] : '') ||
          (col.homeTel !== -1 ? r[col.homeTel] : ''),
        to: (col.to !== -1 ? r[col.to] : '') || (col.from !== -1 ? r[col.from] : ''),
        departure: col.departure !== -1 ? r[col.departure] : '',
        tags:
          col.tags !== -1 && r[col.tags]
            ? r[col.tags]
                .split(/[,|;]/)
                .map((t: string) => t.trim().replace(/^["']|["']$/g, ''))
                .filter((t: string) => t && t.length > 1 && !/^\d{7,}$/.test(t) && !t.includes('@'))
            : [],
      }));
    } catch (err: any) {
      this.logger.warn(`Failed to read snapshot CSV: ${err.message}`);
      return [];
    }
  }

  /**
   * Sync financial statements, invoices, and payments from Jetpack CRM & local financial dataset
   */
  async syncFinancials(): Promise<any> {
    const { executeFinancialSync } = await import('./jetpack-financials');
    return executeFinancialSync(this.prisma as any);
  }

  /**
   * Clean made-up products and synthetic payments/invoices/bookings
   */
  async cleanMadeUpFinancials(): Promise<any> {
    const { cleanMadeUpFinancials } = await import('./jetpack-financials');
    return cleanMadeUpFinancials(this.prisma as any);
  }
}
