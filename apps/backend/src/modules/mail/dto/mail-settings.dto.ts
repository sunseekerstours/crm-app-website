import { Transform } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsEmail,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  Min,
} from 'class-validator';

export class SaveMailRelayConfigDto {
  @IsOptional()
  @IsIn(['AUTO', 'WP_RELAY', 'SMTP'])
  deliveryMode?: 'AUTO' | 'WP_RELAY' | 'SMTP';

  @IsOptional()
  @IsString()
  wpRelayUrl?: string;

  @IsOptional()
  @IsBoolean()
  wpRelayEnabled?: boolean;
}

export class SaveSmtpConfigDto {
  @IsString()
  host!: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(65535)
  port?: number;

  @IsOptional()
  @IsBoolean()
  secure?: boolean;

  @IsString()
  user!: string;

  @IsOptional()
  @IsString()
  pass?: string;

  @IsOptional()
  @IsString()
  from?: string;

  @IsOptional()
  @IsString()
  replyTo?: string;
}

export class SaveNotificationSettingsDto {
  @IsOptional()
  @Transform(({ value }) =>
    Array.isArray(value)
      ? Array.from(new Set(value.map((v) => String(v).trim().toLowerCase()).filter(Boolean)))
      : value,
  )
  @IsArray()
  @IsEmail({}, { each: true })
  recipients?: string[];

  @IsOptional()
  @IsBoolean()
  notifyAssignedAgent?: boolean;

  @IsOptional()
  @IsBoolean()
  notifyOnNewLead?: boolean;

  @IsOptional()
  @IsBoolean()
  notifyOnPayment?: boolean;

  @IsOptional()
  @IsBoolean()
  notifyOnAutomations?: boolean;

  @IsOptional()
  @IsBoolean()
  digestEnabled?: boolean;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(720)
  digestIntervalHours?: number;
}
