import { Global, Module } from '@nestjs/common';

import { AiAllowance } from './ai-allowance.service';
import { ProtectionState } from './protection-state.service';

/** What the guards and the other modules read. Global, and it depends on none of them. */
@Global()
@Module({
  providers: [ProtectionState, AiAllowance],
  exports: [ProtectionState, AiAllowance],
})
export class ProtectionCoreModule {}
