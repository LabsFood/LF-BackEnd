import { Module } from '@nestjs/common';

import { AccountDeletionController } from './account-deletion.controller';
import { AccountErasureService } from './account-erasure.service';
import { AccountDeletionService } from './account-deletion.service';
import { AccountRetentionCron } from './account-retention.cron';
import { AdminClientAccountsController } from './admin-client-accounts.controller';
import { AdminChefsController } from './admin-chefs.controller';
import { AdminChefsService } from './admin-chefs.service';
import { AvatarController } from './avatar.controller';
import { AvatarService } from './avatar.service';
import { ClientInvitationsService } from './client-invitations.service';
import { ClientOverviewService } from './client-overview.service';
import { DataExportService } from './data-export.service';
import { PublicUsersController } from './public-users.controller';
import { UsersController } from './users.controller';
import { UsersService } from './users.service';
import { OwnProfileService } from './own-profile.service';
import { ChefBusinessService } from './chef-business.service';
import { AdminUsersService } from './admin-users.service';

@Module({
  controllers: [
    PublicUsersController,
    UsersController,
    AvatarController,
    AdminChefsController,
    AdminClientAccountsController,
    AccountDeletionController,
  ],
  providers: [
    UsersService,
    OwnProfileService,
    ChefBusinessService,
    AdminUsersService,
    AvatarService,
    AdminChefsService,
    ClientInvitationsService,
    ClientOverviewService,
    AccountDeletionService,
    AccountErasureService,
    DataExportService,
    AccountRetentionCron,
  ],
  exports: [UsersService],
})
export class UsersModule {}
