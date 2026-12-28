import { ApiProperty } from '@nestjs/swagger';
import { IsBoolean, IsIn, IsString, Matches, MaxLength } from 'class-validator';

import { PUSH_TOPICS, type PushTopic } from './domain/push.rules';

const BASE64URL = /^[A-Za-z0-9_-]+={0,2}$/;

export class RemovePushSubscriptionDto {
  @ApiProperty({
    description: 'The address given by the browser (`PushSubscription.endpoint`).',
    example: 'https://fcm.googleapis.com/fcm/send/abc123',
    maxLength: 1024,
  })
  @IsString()
  @MaxLength(1024)
  endpoint!: string;
}

export class SavePushSubscriptionDto extends RemovePushSubscriptionDto {
  @ApiProperty({ description: '`keys.p256dh` of the subscription.', maxLength: 128 })
  @IsString()
  @MaxLength(128)
  @Matches(BASE64URL)
  p256dh!: string;

  @ApiProperty({ description: '`keys.auth` of the subscription.', maxLength: 64 })
  @IsString()
  @MaxLength(64)
  @Matches(BASE64URL)
  auth!: string;
}

export class PushTopicDto {
  @ApiProperty({ enum: PUSH_TOPICS })
  @IsIn(PUSH_TOPICS)
  topic!: PushTopic;

  @ApiProperty({ description: '`false`: nothing more on this topic.' })
  @IsBoolean()
  enabled!: boolean;
}
