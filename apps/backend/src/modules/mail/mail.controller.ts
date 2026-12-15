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
  @ApiOperation({ summary: 'Send a test email using configured SMTP provider' })
  async sendTest(@Body() dto: SendTestEmailDto) {
    const result = await this.mailService.sendMail({
      to: dto.to,
      subject: '[Sunseekers CRM] SMTP Test Email Verification',
      html: `
        <div style="font-family: sans-serif; padding: 20px; color: #1e293b;">
          <h2 style="color: #008744;">SMTP Mailer Verification Successful</h2>
          <p>Your external SMTP email server is correctly configured and ready to deliver real-time form leads and automated CRM alerts.</p>
          <p><strong>Timestamp:</strong> ${new Date().toISOString()}</p>
        </div>
      `,
    });

    return {
      success: true,
      simulated: Boolean(result.simulated),
      transport: result.transport || 'unknown',
      message: result.simulated
        ? `Simulated only — activate the WordPress Mail Relay plugin on sunseekerstours.com or configure SMTP above.`
        : `Test email successfully delivered to ${dto.to} via ${result.transport === 'wp_mail' ? 'WordPress Built-In Mailer' : 'SMTP'}!`,
      result,
    };
  }
}
