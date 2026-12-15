import { Body, Controller, Get, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { RequirePermissions } from '@app/common/decorators/permissions.decorator';
import { Permission } from '@app/common/permissions';
import { MailService } from './mail.service';
import { SendTestEmailDto } from './dto/send-test-email.dto';
import {
  SaveMailRelayConfigDto,
  SaveNotificationSettingsDto,
  SaveSmtpConfigDto,
} from './dto/mail-settings.dto';

@ApiTags('mail')
@ApiBearerAuth()
@Controller('mail')
export class MailController {
  constructor(private readonly mailService: MailService) {}

  @Get('status')
  @RequirePermissions(Permission.SETTINGS_VIEW)
  @ApiOperation({ summary: 'Check WordPress Mail Relay & SMTP configuration status' })
  getStatus(@Query('probe') probe?: string) {
    return this.mailService.getStatus(probe === '1' || probe === 'true');
  }

  @Post('relay-config')
  @RequirePermissions(Permission.SETTINGS_UPDATE)
  @ApiOperation({ summary: 'Save email delivery mode and WordPress Mail Relay settings' })
  saveRelayConfig(@Body() dto: SaveMailRelayConfigDto) {
    return this.mailService.saveRelayConfig(dto);
  }

  @Post('smtp-config')
  @RequirePermissions(Permission.SETTINGS_UPDATE)
  @ApiOperation({ summary: 'Save SMTP configuration and verify live connection' })
  saveSmtpConfig(@Body() dto: SaveSmtpConfigDto) {
    return this.mailService.saveSmtpConfig(dto);
  }

  @Get('notification-settings')
  @RequirePermissions(Permission.SETTINGS_VIEW)
  @ApiOperation({ summary: 'Get automated email notification recipients and schedule' })
  getNotificationSettings() {
    return this.mailService.getNotificationSettings();
  }

  @Post('notification-settings')
  @RequirePermissions(Permission.SETTINGS_UPDATE)
  @ApiOperation({ summary: 'Save automated email notification recipients and schedule' })
  saveNotificationSettings(@Body() dto: SaveNotificationSettingsDto) {
    return this.mailService.saveNotificationSettings(dto);
  }

  @Post('send-digest')
  @RequirePermissions(Permission.SETTINGS_UPDATE)
  @ApiOperation({ summary: 'Trigger an immediate automated operations & leads email digest' })
  sendDigestNow() {
    return this.mailService.sendPeriodicDigestEmail(true);
  }

  @Post('test')
  @RequirePermissions(Permission.SETTINGS_UPDATE)
  @ApiOperation({ summary: 'Send a test email using WordPress Mailer or configured SMTP provider' })
  async sendTest(@Body() dto: SendTestEmailDto) {
    const cleanTo = dto.to.trim().toLowerCase();
    try {
      const result = await this.mailService.sendMail({
        to: cleanTo,
        subject: 'Sunseekers CRM — Email Delivery Test',
        text: `Hello from Sunseekers Tours CRM! Your automated email delivery is working properly. Sent at ${new Date().toISOString()}.`,
        html: `
          <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; padding: 24px; color: #1e293b; max-width: 560px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 10px;">
            <h2 style="color: #008744; margin-top: 0;">Sunseekers CRM Email Delivery Ready</h2>
            <p style="line-height: 1.6;">Your CRM notification system is connected and ready to deliver real-time website form alerts, payment confirmations, and scheduled activity summaries.</p>
            <p style="font-size: 13px; color: #64748b; margin-bottom: 0;"><strong>Sent To:</strong> ${cleanTo}<br/><strong>Timestamp:</strong> ${new Date().toISOString()}</p>
          </div>
        `,
      });

      const via =
        result.transport === 'wp_mail'
          ? 'WordPress Built-In Mailer'
          : result.transport === 'smtp'
            ? 'SMTP'
            : result.transport || 'mailer';

      return {
        success: true,
        simulated: Boolean(result.simulated),
        transport: result.transport || 'unknown',
        message: result.simulated
          ? `Simulated only — activate the WordPress Mail Relay plugin on sunseekerstours.com or configure SMTP above.`
          : `Test email sent to ${cleanTo} via ${via}! Check your inbox (and Spam/Junk folder once if this is your first WordPress test).`,
        result,
      };
    } catch (err: any) {
      return {
        success: false,
        simulated: false,
        transport: 'error',
        message: err?.message || 'Failed to deliver test email',
      };
    }
  }
}
