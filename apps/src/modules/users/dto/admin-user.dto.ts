import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsEmail, IsString, Length } from 'class-validator';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

/**
 * Pre-registration of a client by an admin. No role and no password on purpose
 * (MajorD 22/12): a role comes from its own sign-up path, and the emailed link is
 * the only way in.
 */
export class PreRegisterClientDto {
  @ApiProperty({
    example: 'marie@exemple.fr',
    description: 'Where the sign-in link goes. Must not have an account yet.',
  })
  @Transform(trim)
  @IsEmail()
  @Length(3, 320)
  email!: string;

  @ApiProperty({ example: 'Marie' })
  @Transform(trim)
  @IsString()
  @Length(1, 120)
  firstName!: string;

  @ApiProperty({ example: 'Dupont' })
  @Transform(trim)
  @IsString()
  @Length(1, 120)
  lastName!: string;
}

export class ClientInvitationDto {
  @ApiProperty({
    example: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11',
    description: 'The account id (`users.id`).',
  })
  userId!: string;

  @ApiProperty({ example: 'marie@exemple.fr' })
  sentTo!: string;

  @ApiProperty({
    example: true,
    description:
      '`false`: the account exists but the email did not leave. Send it again with ' +
      '`POST /admin/users/{id}/sign-in-link`.',
  })
  delivered!: boolean;

  @ApiProperty({ example: '2026-12-29T11:22:10.004Z' })
  expiresAt!: Date;
}
