import { Body, Controller, ForbiddenException, Get, Headers, Post, Query } from '@nestjs/common';
import { ApiTags, ApiBearerAuth } from '@nestjs/swagger';
import { Public } from '@app/common/decorators/public.decorator';
import { RequirePermissions } from '@app/common/decorators/permissions.decorator';
import { Permission } from '@app/common/permissions';
import { JetpackContactInput, JetpackCrmService } from './jetpack-crm.service';

@ApiTags('jetpack-crm')
@Controller('jetpack-crm')
export class JetpackCrmController {
  constructor(private readonly jetpackService: JetpackCrmService) {}

  @Public()
  @Get('status')
  getStatus(@Query('full') full?: string) {
    return this.jetpackService.getStatus(full === '1' || full === 'true');
  }

  /**
   * Public webhook endpoint for WordPress forms (WP Travel Engine, Elementor, CF7, WPForms, Gravity Forms).
   * Accepts the shared secret in x-sunseekers-webhook-secret or x-jetpack-webhook-secret.
   */
  @Public()
  @Post('webhook')
  async handleWebhook(
    @Body() body: Record<string, any>,
    @Headers('x-sunseekers-webhook-secret') sunseekersSecret?: string,
    @Headers('x-jetpack-webhook-secret') jetpackSecret?: string,
  ) {
    const provided = sunseekersSecret || jetpackSecret;
    if (!this.jetpackService.verifyWebhookSecret(provided)) {
      throw new ForbiddenException('Invalid or missing webhook secret');
    }
    return this.jetpackService.handleWordPressWebhook(body);
  }

  /**
   * Trigger on-demand sync from Jetpack CRM to Sunseeker CRM
   */
  @ApiBearerAuth()
  @Post('sync')
  @RequirePermissions(Permission.SETTINGS_UPDATE)
  async syncFromJetpack(@Body() body?: { limit?: number }) {
    return this.jetpackService.importFromJetpack({ limit: body?.limit });
  }

  /**
   * Trigger financial synchronization (Invoices, Payments, Revenue breakdown)
   */
  @ApiBearerAuth()
  @Post('sync-financials')
  @RequirePermissions(Permission.SETTINGS_UPDATE)
  async syncFinancials() {
    return this.jetpackService.syncFinancials();
  }

  /**
   * Clean made-up products, synthetic payments, and fake bookings
   */
  @ApiBearerAuth()
  @Post('clean-financials')
  @RequirePermissions(Permission.SETTINGS_UPDATE)
  async cleanFinancials() {
    return this.jetpackService.cleanMadeUpFinancials();
  }

  /**
   * View raw contacts from Jetpack CRM
   */
  @ApiBearerAuth()
  @Get('contacts')
  @RequirePermissions(Permission.SETTINGS_VIEW)
  async getContacts(@Query('perpage') perpage?: string) {
    return this.jetpackService.getCustomers({ perpage: perpage ? parseInt(perpage, 10) : 50 });
  }

  @ApiBearerAuth()
  @Post('sync-test')
  @RequirePermissions(Permission.SETTINGS_UPDATE)
  syncTest(@Body() body: Partial<JetpackContactInput>) {
    const contact: JetpackContactInput = {
      email: body.email || `test-${Date.now()}@sunseekerstours.com`,
      fname: body.fname || 'Sunseeker',
      lname: body.lname || 'Web Lead',
      status: body.status || 'Lead',
      mobtel: body.mobtel || '',
      tags: body.tags || ['WEBSITE_REQUEST', 'MANUAL_TEST'],
      notes: body.notes || 'Test sync initiated from Sunseeker CRM API',
    };
    return this.jetpackService.syncContact(contact);
  }
}
