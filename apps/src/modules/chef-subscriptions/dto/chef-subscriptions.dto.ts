import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsEnum,
  IsIn,
  IsOptional,
  IsString,
  IsUrl,
  Matches,
  MaxLength,
  ValidateIf,
} from 'class-validator';

import { ChefSubscriptionPlan } from '../../../generated/prisma/client';
import { GRID_TIERS, type GridTier } from '../../platform-settings/chef-tier-grid';

const PLAN_HELP = '`committed`: 12 months. `monthly`: no commitment.';

export class SubscriptionChangeDto {
  @ApiProperty({
    enum: GRID_TIERS,
    description: '`tier_1` ends the subscription.',
    example: 'tier_3',
  })
  @IsIn(GRID_TIERS)
  tier!: GridTier;

  @ApiPropertyOptional({
    enum: ChefSubscriptionPlan,
    description: `${PLAN_HELP} Required except for \`tier_1\`.`,
    example: 'committed',
  })
  @ValidateIf((dto: SubscriptionChangeDto) => dto.tier !== 'tier_1')
  @IsEnum(ChefSubscriptionPlan)
  plan?: ChefSubscriptionPlan;
}

export class ReturnUrlDto {
  @ApiProperty({
    description: 'Where Stripe’s page sends back, on a Lab’s Food site.',
    example:
      'https://batchcooking.labsfood.fr/retour-stripe?vers=/espace-chef/remuneration',
  })
  @IsUrl({ require_tld: false, require_protocol: true })
  @MaxLength(500)
  returnUrl!: string;
}

export class ChangeSubscriptionDto extends SubscriptionChangeDto {
  @ApiProperty({
    description: 'Where Stripe’s page sends back, on a Lab’s Food site.',
    example:
      'https://batchcooking.labsfood.fr/retour-stripe?vers=/espace-chef/remuneration',
  })
  @IsUrl({ require_tld: false, require_protocol: true })
  @MaxLength(500)
  returnUrl!: string;
}

export class ConfirmSubscriptionDto {
  @ApiProperty({ description: 'The `session_id` Stripe added.', example: 'cs_test_a1b2' })
  @IsString()
  @MaxLength(255)
  sessionId!: string;
}

export const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

export class SubscriptionInvoicesQueryDto {
  @ApiPropertyOptional({
    description: 'Paris month of the payments; the latest one with a payment by default.',
    example: '2026-12',
  })
  @IsOptional()
  @Matches(MONTH)
  month?: string;
}
