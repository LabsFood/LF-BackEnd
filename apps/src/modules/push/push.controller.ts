import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Put,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';

import { ClerkAuthGuard, ClerkUser } from '../../auth/clerk-auth.guard';
import { CurrentClerkUser } from '../../auth/current-clerk-user.decorator';
import { ApiClerkAuthResponses } from '../../common/swagger/auth-responses';
import { TAGS } from '../../common/swagger/tags';
import { RemovePushSubscriptionDto, SavePushSubscriptionDto } from './dto';
import { PushService } from './push.service';

@ApiTags(TAGS.me)
@ApiBearerAuth()
@UseGuards(ClerkAuthGuard)
@Controller('me/push')
export class PushController {
  constructor(private readonly push: PushService) {}

  @Get()
  @ApiOperation({
    summary: 'Phone notifications: the key the browser subscribes with',
    description: '`publicKey` is `null` while they are not configured: offer nothing.',
  })
  @ApiOkResponse({
    description: 'The public VAPID key, or `null`.',
    schema: {
      type: 'object',
      properties: { publicKey: { type: 'string', nullable: true } },
      required: ['publicKey'],
    },
  })
  @ApiClerkAuthResponses()
  settings() {
    return this.push.settings();
  }

  @Put('subscriptions')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Receive notifications on this device',
    description:
      'After the person accepted in the browser. New message, session confirmed, ' +
      'reminder the evening before. Same endpoint again: the row is updated.',
  })
  @ApiNoContentResponse({ description: 'Saved.' })
  @ApiUnprocessableEntityResponse({
    description: '`PUSH_ENDPOINT_REFUSED`: not the address of a known push service.',
  })
  @ApiServiceUnavailableResponse({ description: '`PUSH_UNAVAILABLE`: not configured.' })
  @ApiClerkAuthResponses()
  subscribe(@CurrentClerkUser() user: ClerkUser, @Body() dto: SavePushSubscriptionDto) {
    return this.push.subscribe(user.userId, dto);
  }

  @Delete('subscriptions')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Stop notifications on this device',
    description: 'Also called at sign-out. Idempotent.',
  })
  @ApiNoContentResponse({ description: 'This device receives nothing more.' })
  @ApiClerkAuthResponses()
  unsubscribe(
    @CurrentClerkUser() user: ClerkUser,
    @Body() dto: RemovePushSubscriptionDto,
  ) {
    return this.push.unsubscribe(user.userId, dto.endpoint);
  }
}
