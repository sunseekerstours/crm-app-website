import { Injectable } from '@nestjs/common';
import { PrismaService } from '@app/prisma/prisma.service';
import { AuditService } from '@app/modules/audit/audit.service';
import { TimelineService } from '@app/modules/timeline/timeline.service';
import { ApiNotFoundException, ErrorCode } from '@app/common/errors';
import { RequestContext } from '@app/common/request-context';
import { CreateCustomerDto } from './dto/create-customer.dto';
import { UpdateCustomerDto } from './dto/update-customer.dto';
import { ImportCustomersDto } from './dto/import-customers.dto';
import {
  AuditableAction,
  CustomerStatus,
  LeadSource,
  LeadStage,
  TaskPriority,
  TaskStatus,
} from '@prisma/client';

export interface ListParams {
  page: number;
  limit: number;
  search?: string;
  status?: string;
  tag?: string;
}

@Injectable()
export class CustomersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly timeline: TimelineService,
  ) {}

  async create(dto: CreateCustomerDto, ctx: RequestContext) {
    const customer = await this.prisma.customer.create({
      data: {
        firstName: dto.firstName,
        lastName: dto.lastName,
        email: dto.email,
        phone: dto.phone,
        whatsapp: dto.whatsapp,
        nationality: dto.nationality,
        country: dto.country,
        address: dto.address,
        dateOfBirth: dto.dateOfBirth ? new Date(dto.dateOfBirth) : undefined,
        preferredLanguage: dto.preferredLanguage,
        preferredCommunication: dto.preferredCommunication,
        leadSource: dto.leadSource,
        status: dto.status,
        assignedStaffId: dto.assignedStaffId,
        companyId: dto.companyId,
        tags: dto.tags ?? [],
        products: dto.productIds?.length
          ? { create: dto.productIds.map((productId) => ({ productId })) }
          : undefined,
      },
    });

    if (dto.linkedLeadId) {
      await this.prisma.lead.updateMany({
        where: { id: dto.linkedLeadId, customerId: null },
        data: { customerId: customer.id },
      });
    }
    if (dto.linkedDealId) {
      await this.prisma.deal.updateMany({
        where: { id: dto.linkedDealId, customerId: null },
        data: { customerId: customer.id },
      });
    }

    await this.audit.record({
      userId: ctx.userId,
      action: AuditableAction.CUSTOMER_CREATED,
      entityType: 'Customer',
      entityId: customer.id,
      after: { email: customer.email, name: `${customer.firstName} ${customer.lastName}` },
      ipAddress: ctx.ipAddress,
      userAgent: ctx.userAgent,
      requestId: ctx.requestId,
    });

    await this.timeline.record({
      entityType: 'CUSTOMER',
      entityId: customer.id,
      type: 'customer.created',
      title: 'Customer created',
      description: `${customer.firstName} ${customer.lastName}`,
      actorId: ctx.userId,
    });

    // Optional initial Note on Customer
    if (dto.notes?.trim()) {
      await this.prisma.note.create({
        data: {
          content: dto.notes.trim(),
          customerId: customer.id,
          createdById: ctx.userId ?? undefined,
        },
      });

      await this.timeline.record({
        entityType: 'CUSTOMER',
        entityId: customer.id,
        type: 'customer.note_added',
        title: 'Initial note added',
        description: dto.notes.trim().slice(0, 150),
        actorId: ctx.userId,
      });
    }

    // Optional follow-up reminder Task
    if (dto.followUpReminderDate) {
      const dueDate = new Date(dto.followUpReminderDate);
      if (!isNaN(dueDate.getTime())) {
        const priority =
          dto.followUpReminderPriority &&
          ['LOW', 'NORMAL', 'HIGH', 'URGENT'].includes(dto.followUpReminderPriority)
            ? (dto.followUpReminderPriority as TaskPriority)
            : TaskPriority.HIGH;

        const reminderTitle =
          dto.followUpReminderTitle?.trim() ||
          `Follow-up with ${customer.firstName} ${customer.lastName}`;

        await this.prisma.task.create({
          data: {
            title: reminderTitle,
            description: dto.notes
              ? `Customer Note: ${dto.notes.trim()}`
              : `Scheduled follow-up reminder for customer ${customer.firstName} ${customer.lastName}.`,
            dueDate,
            priority,
            status: TaskStatus.PENDING,
            customerId: customer.id,
            assignedToId: customer.assignedStaffId || ctx.userId || undefined,
            createdById: ctx.userId || undefined,
          },
        });

        await this.timeline.record({
          entityType: 'CUSTOMER',
          entityId: customer.id,
          type: 'customer.followup_scheduled',
          title: 'Follow-up scheduled',
          description: `${reminderTitle} due ${dueDate.toLocaleDateString()}`,
          actorId: ctx.userId,
        });
      }
    }

    return customer;
  }

  async findAll(params: ListParams) {
    const where = this.buildWhere(params);
    const [items, total] = await Promise.all([
      this.prisma.customer.findMany({
        where,
        skip: (params.page - 1) * params.limit,
        take: params.limit,
        orderBy: [{ updatedAt: 'desc' }, { createdAt: 'desc' }],
        include: {
          company: { select: { id: true, name: true } },
          products: { select: { product: { select: { id: true, name: true, category: true } } } },
        },
      }),
      this.prisma.customer.count({ where }),
    ]);

    return {
      items: items.map((c) => ({ ...c, products: (c.products ?? []).map((p) => p.product) })),
      total,
      page: params.page,
      limit: params.limit,
      totalPages: Math.ceil(total / params.limit),
      paginated: true as const,
    };
  }

  async findById(id: string) {
    const customer = await this.prisma.customer.findUnique({
      where: { id },
      include: {
        company: { select: { id: true, name: true } },
        leads: { select: { id: true, stage: true } },
        deals: { select: { id: true, name: true, stage: true } },
        products: { include: { product: { select: { id: true, name: true, category: true } } } },
      },
    });
    if (!customer) {
      throw new ApiNotFoundException(ErrorCode.RESOURCE_NOT_FOUND, 'Customer not found');
    }
    return {
      ...customer,
      products: (customer.products ?? []).map((p) => p.product),
    };
  }

  async update(id: string, dto: UpdateCustomerDto, ctx: RequestContext) {
    const existing = await this.prisma.customer.findUnique({ where: { id } });
    if (!existing) {
      throw new ApiNotFoundException(ErrorCode.RESOURCE_NOT_FOUND, 'Customer not found');
    }

    const updated = await this.prisma.customer.update({
      where: { id },
      data: {
        firstName: dto.firstName,
        lastName: dto.lastName,
        email: dto.email,
        phone: dto.phone,
        whatsapp: dto.whatsapp,
        nationality: dto.nationality,
        country: dto.country,
        address: dto.address,
        dateOfBirth: dto.dateOfBirth ? new Date(dto.dateOfBirth) : undefined,
        preferredLanguage: dto.preferredLanguage,
        preferredCommunication: dto.preferredCommunication,
        leadSource: dto.leadSource,
        status: dto.status,
        assignedStaffId: dto.assignedStaffId,
        companyId: dto.companyId,
        tags: dto.tags,
        products: dto.productIds
          ? { deleteMany: {}, create: dto.productIds.map((productId) => ({ productId })) }
          : undefined,
      },
    });

    if (dto.linkedLeadId) {
      await this.prisma.lead.updateMany({
        where: { id: dto.linkedLeadId, customerId: null },
        data: { customerId: id },
      });
    }
    if (dto.linkedDealId) {
      await this.prisma.deal.updateMany({
        where: { id: dto.linkedDealId, customerId: null },
        data: { customerId: id },
      });
    }

    await this.audit.record({
      userId: ctx.userId,
      action: AuditableAction.CUSTOMER_UPDATED,
      entityType: 'Customer',
      entityId: id,
      before: { status: existing.status, name: `${existing.firstName} ${existing.lastName}` },
      after: { status: updated.status, name: `${updated.firstName} ${updated.lastName}` },
      ipAddress: ctx.ipAddress,
      userAgent: ctx.userAgent,
      requestId: ctx.requestId,
    });

    await this.timeline.record({
      entityType: 'CUSTOMER',
      entityId: id,
      type: 'customer.updated',
      title: 'Customer updated',
      actorId: ctx.userId,
    });

    return updated;
  }

  async remove(id: string, ctx: RequestContext) {
    const existing = await this.prisma.customer.findUnique({ where: { id } });
    if (!existing) {
      throw new ApiNotFoundException(ErrorCode.RESOURCE_NOT_FOUND, 'Customer not found');
    }
    await this.prisma.customer.delete({ where: { id } });

    await this.audit.record({
      userId: ctx.userId,
      action: AuditableAction.CUSTOMER_DELETED,
      entityType: 'Customer',
      entityId: id,
      before: { email: existing.email },
      ipAddress: ctx.ipAddress,
      userAgent: ctx.userAgent,
      requestId: ctx.requestId,
    });

    return { success: true };
  }

  async getTags(): Promise<string[]> {
    const customers = await this.prisma.customer.findMany({
      select: { tags: true },
    });
    const set = new Set<string>();
    for (const c of customers) {
      if (Array.isArray(c.tags)) {
        for (const t of c.tags) {
          if (t && t.trim()) set.add(t.trim());
        }
      }
    }
    return Array.from(set).sort();
  }

  async importBulk(dto: ImportCustomersDto, ctx: RequestContext) {
    const duplicateMode = dto.duplicateMode || 'MERGE';
    const baseTags = Array.from(
      new Set(['CSV_IMPORT', ...(dto.defaultTags || []).map((t) => t.trim()).filter(Boolean)]),
    );

    let created = 0;
    let updated = 0;
    let skipped = 0;
    let leadsCreated = 0;
    const errors: string[] = [];

    const rows = (dto.rows || []).slice(0, 5000);

    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      try {
        const email = (r.email || '').trim().toLowerCase() || undefined;
        const phone = (r.phone || '').trim() || undefined;
        const whatsapp = (r.whatsapp || '').trim() || undefined;
        let firstName = (r.firstName || '').trim();
        let lastName = (r.lastName || '').trim();

        if (!firstName && r.fullName) {
          const parts = r.fullName.trim().split(/\s+/);
          firstName = parts[0] || '';
          lastName = parts.slice(1).join(' ');
        }

        if (!firstName && !lastName && !email && !phone) {
          skipped++;
          continue;
        }

        if (!firstName) {
          firstName = email ? email.split('@')[0] : 'Imported';
        }

        const rowTags = (r.tags || '')
          .split(/[,|;]/)
          .map((t) => t.trim())
          .filter(Boolean);
        const mergedRowTags = Array.from(new Set([...baseTags, ...rowTags]));

        const rawStatus = (r.status || '').trim().toUpperCase();
        const status: CustomerStatus =
          rawStatus === 'INACTIVE'
            ? CustomerStatus.INACTIVE
            : rawStatus === 'BLOCKED'
              ? CustomerStatus.BLOCKED
              : CustomerStatus.ACTIVE;

        const cleanPhone = (phone || whatsapp || '').replace(/[\s\-()+]/g, '');
        const orMatchers: any[] = [];
        if (email) orMatchers.push({ email: { equals: email, mode: 'insensitive' } });
        if (cleanPhone.length >= 7) {
          orMatchers.push({ phone: { contains: cleanPhone.slice(-9) } });
        }

        const existing =
          orMatchers.length > 0
            ? await this.prisma.customer.findFirst({ where: { OR: orMatchers } })
            : null;

        let customerId: string;

        if (existing) {
          customerId = existing.id;
          if (duplicateMode === 'SKIP') {
            skipped++;
          } else {
            const combinedTags = Array.from(
              new Set([...(existing.tags || []), ...mergedRowTags]),
            );
            await this.prisma.customer.update({
              where: { id: existing.id },
              data: {
                phone: existing.phone || phone,
                whatsapp: existing.whatsapp || whatsapp || phone,
                country: existing.country || r.country?.trim() || undefined,
                address: existing.address || r.address?.trim() || undefined,
                tags: combinedTags,
              },
            });
            if (r.notes?.trim()) {
              await this.prisma.note.create({
                data: {
                  content: `[CSV Import] ${r.notes.trim()}`,
                  customerId: existing.id,
                  createdById: ctx.userId ?? undefined,
                },
              });
            }
            updated++;
          }
        } else {
          const newCustomer = await this.prisma.customer.create({
            data: {
              firstName,
              lastName,
              email,
              phone,
              whatsapp: whatsapp || phone,
              country: r.country?.trim() || undefined,
              address: r.address?.trim() || undefined,
              status,
              leadSource: LeadSource.IMPORT,
              tags: mergedRowTags,
            },
          });
          customerId = newCustomer.id;
          if (r.notes?.trim()) {
            await this.prisma.note.create({
              data: {
                content: r.notes.trim(),
                customerId: newCustomer.id,
                createdById: ctx.userId ?? undefined,
              },
            });
          }
          created++;
        }

        if (dto.alsoCreateLeads) {
          const existingLead = email
            ? await this.prisma.lead.findFirst({
                where: { email: { equals: email, mode: 'insensitive' } },
              })
            : null;
          if (!existingLead) {
            await this.prisma.lead.create({
              data: {
                firstName,
                lastName,
                email,
                phone,
                whatsapp: whatsapp || phone,
                source: LeadSource.IMPORT,
                stage: LeadStage.NEW,
                customerId,
                campaign: 'CSV Import',
                tags: mergedRowTags,
              },
            });
            leadsCreated++;
          }
        }
      } catch (err: any) {
        errors.push(`Row ${i + 1}: ${err?.message || 'Import error'}`);
      }
    }

    await this.audit.record({
      userId: ctx.userId,
      action: AuditableAction.CUSTOMER_CREATED,
      entityType: 'CustomerImport',
      after: { totalRows: rows.length, created, updated, skipped, leadsCreated },
      ipAddress: ctx.ipAddress,
      userAgent: ctx.userAgent,
      requestId: ctx.requestId,
    });

    return {
      success: true,
      totalRows: rows.length,
      created,
      updated,
      skipped,
      leadsCreated,
      errors: errors.slice(0, 25),
    };
  }

  private buildWhere(params: ListParams) {
    const where: Record<string, unknown> = {};
    if (params.search) {
      where.OR = [
        { firstName: { contains: params.search, mode: 'insensitive' } },
        { lastName: { contains: params.search, mode: 'insensitive' } },
        { email: { contains: params.search, mode: 'insensitive' } },
        { phone: { contains: params.search } },
      ];
    }
    if (params.status) {
      where.status = params.status;
    }
    if (params.tag) {
      where.tags = { has: params.tag };
    }
    return where;
  }
}
