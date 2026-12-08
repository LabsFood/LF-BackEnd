import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  Length,
  ValidateIf,
} from 'class-validator';

import { SapDeclarationType, SapExternalStatus } from '../../../generated/prisma/client';

/**
 * How a chef is declared for "service à la personne" activity:
 * - `type_a_nova` — the chef holds their own NOVA declaration (`novaCode` required).
 * - `type_b_cooperative` — the chef declares through a cooperative such as a SAP cooperative
 *   (`cooperativeName` + `cooperativeMembershipProof` required).
 */
export const SAP_DECLARATION_TYPES = [
  'type_a_nova',
  'type_b_cooperative',
] as const satisfies readonly SapDeclarationType[];

/**
 * What a chef may send. `type_b_cooperative` is only kept, never chosen: a chef covered
 * by their cooperative since their candidature (reopened 08/12/2026) can keep it while
 * editing the rest, or move to their own NOVA; nobody can move into it from here.
 */
export const SAP_DECLARATION_TYPES_ALLOWED = [
  'type_a_nova',
  'type_b_cooperative',
] as const satisfies readonly SapDeclarationType[];

export const SAP_EXTERNAL_STATUSES = [
  'not_started',
  'pending',
  'active',
] as const satisfies readonly SapExternalStatus[];

/**
 * Fields a chef may set on their own `sap_profiles` row.
 *
 * `urssafTiersPrestationStatus` is absent by design —
 * same rule as `isActive`/`isVerified` on `chef_profiles`: a chef must not be able to
 * declare themselves habilitated. An admin writes them through
 * `PATCH /admin/chefs/:id/sap-external-status`. Batch cookers hold no CRCESU affiliation:
 * prefinanced CESU is paid to the platform (`payments/cesu-collector.ts`).
 */
export class UpdateMeSapProfileDto {
  @ApiProperty({
    enum: SAP_DECLARATION_TYPES_ALLOWED,
    description:
      'Declaration route: the chef own NOVA, which requires `novaCode`, or ' +
      '`type_b_cooperative`, which only a chef already covered by their cooperative ' +
      '(from the candidature) may keep (`409 SAP_COOPERATIVE_NOT_ALLOWED` otherwise). ' +
      'Invoicing is the same either way.',
    example: 'type_a_nova',
  })
  @IsIn(SAP_DECLARATION_TYPES_ALLOWED)
  declarationType!: SapDeclarationType;

  @ApiPropertyOptional({
    maxLength: 64,
    description:
      'NOVA declaration number. Required when `declarationType` is `type_a_nova`.',
    example: 'SAP123456789',
  })
  @ValidateIf((dto: UpdateMeSapProfileDto) => dto.declarationType === 'type_a_nova')
  @IsString()
  @IsNotEmpty()
  @Length(1, 64)
  novaCode?: string;

  @ApiPropertyOptional({
    maxLength: 255,
    description:
      'Cooperative that covers the chef, with `type_b_cooperative`. Optional: the name ' +
      'given in the candidature is kept when omitted.',
    example: 'Unico',
  })
  @IsOptional()
  @IsString()
  @Length(0, 255)
  cooperativeName?: string;

  @ApiPropertyOptional({
    maxLength: 512,
    description:
      'Legacy free-text proof. The proof is now the `sap-cooperative` document of the ' +
      'dossier; optional, kept when omitted.',
    example: null,
  })
  @IsOptional()
  @IsString()
  @Length(0, 512)
  cooperativeMembershipProof?: string;

  @ApiPropertyOptional({
    description:
      'Opt in to being paid in prefinanced CESU. The client pays the platform’s own ' +
      'CRCESU affiliation: batch cookers no longer need a NAN.',
    example: true,
  })
  @IsOptional()
  @IsBoolean()
  acceptsCesu?: boolean;
}

/**
 * Admin body for `PATCH /admin/chefs/:id/sap-external-status`.
 *
 * This status is absent from every self-service DTO — same rule as
 * `isActive` / `isVerified`: no self-habilitation.
 */
export class UpdateSapExternalStatusDto {
  @ApiPropertyOptional({
    enum: SAP_EXTERNAL_STATUSES,
    description: 'URSSAF "tiers de prestation" habilitation.',
    example: 'pending',
  })
  @IsOptional()
  @IsIn(SAP_EXTERNAL_STATUSES)
  urssafTiersPrestationStatus?: SapExternalStatus;
}

/** `GET` / `PATCH /me/chef-profile/sap` response. */
export class SapProfileDto {
  @ApiProperty({
    example: '7b3c5d1e-2f4a-4b6c-8d9e-0a1b2c3d4e5f',
    format: 'uuid',
    description: 'SAP profile primary key.',
  })
  id!: string;

  @ApiProperty({
    example: 'c2eebc99-9c0b-4ef8-bb6d-6bb9bd380a33',
    format: 'uuid',
    description: 'Owning `chef_profiles.id`.',
  })
  chefProfileId!: string;

  @ApiProperty({ enum: SAP_DECLARATION_TYPES, description: 'Declaration route.' })
  declarationType!: SapDeclarationType;

  @ApiPropertyOptional({
    example: 'SAP912345678',
    nullable: true,
    description: 'NOVA declaration number.',
  })
  novaCode?: string | null;

  @ApiProperty({
    enum: SAP_EXTERNAL_STATUSES,
    description:
      'URSSAF "tiers de prestation" habilitation, admin-maintained through ' +
      '`PATCH /admin/chefs/:id/sap-external-status`.',
    example: 'not_started',
  })
  urssafTiersPrestationStatus!: SapExternalStatus;

  @ApiPropertyOptional({
    example: null,
    nullable: true,
    description: 'Cooperative name (type B).',
  })
  cooperativeName?: string | null;

  @ApiPropertyOptional({
    example: null,
    nullable: true,
    description: 'Membership proof URL or storage key (type B).',
  })
  cooperativeMembershipProof?: string | null;

  @ApiProperty({
    description: 'Whether the chef accepts prefinanced CESU, paid to the platform NAN.',
    example: false,
  })
  acceptsCesu!: boolean;
}

/**
 * `PATCH /me/chef-profile/payment-methods` body (MajorD, 08/12/2026): the means of
 * payment the batch cooker takes besides the card. Each one omitted is left as it is.
 */
export class UpdateChefPaymentMethodsDto {
  @ApiPropertyOptional({
    description: 'Take prefinanced CESU, paid to Lab’s Food, which pays the cook back.',
    example: true,
  })
  @IsOptional()
  @IsBoolean()
  cesuEnabled?: boolean;

  @ApiPropertyOptional({
    description: 'Take the URSSAF immediate advance, requested under Lab’s Food’s SAP.',
    example: true,
  })
  @IsOptional()
  @IsBoolean()
  immediateAdvanceEnabled?: boolean;
}

/** `GET` / `PATCH /me/chef-profile/payment-methods` response. */
export class ChefPaymentMethodsDto {
  @ApiProperty({
    description:
      'The card is always taken, once the payout account can be charged and paid out.',
    example: true,
  })
  cardReady!: boolean;

  @ApiProperty({ description: 'Prefinanced CESU taken.', example: true })
  cesuEnabled!: boolean;

  @ApiProperty({ description: 'URSSAF immediate advance taken.', example: true })
  immediateAdvanceEnabled!: boolean;
}
