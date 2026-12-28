import { Module } from '@nestjs/common';

import { CodesCoreModule } from '../codes/codes-core.module';
import { UsersModule } from '../users/users.module';
import { ChefApplicationsAdminController } from './chef-applications-admin.controller';
import {
  ChefApplicationsController,
  MyChefApplicationController,
} from './chef-applications.controller';
import { ChefDocumentsController } from './chef-documents.controller';
import { ReferentialsController } from './referentials.controller';
import { ChefApplicationsAdminService } from './services/chef-applications-admin.service';
import { ChefApplicationsService } from './services/chef-applications.service';
import { ChefDocumentsService } from './services/chef-documents.service';
import { ChefDossierCron } from './services/chef-dossier.cron';
import { ChefOnboardingMailer } from './services/chef-onboarding.mailer';
import { HeldApplicationsService } from './services/held-applications.service';
import { KycStorageService } from './services/kyc-storage.service';
import { SubmissionLimit } from './services/submission-limit';

/** FLOW-01 — candidature, KYC documents, admin validation, living dossier. */
@Module({
  imports: [UsersModule, CodesCoreModule],
  controllers: [
    ChefApplicationsController,
    MyChefApplicationController,
    ChefApplicationsAdminController,
    ChefDocumentsController,
    ReferentialsController,
  ],
  providers: [
    ChefApplicationsService,
    ChefApplicationsAdminService,
    ChefDocumentsService,
    ChefDossierCron,
    ChefOnboardingMailer,
    HeldApplicationsService,
    KycStorageService,
    SubmissionLimit,
  ],
  // KycStorageService: the private bucket, also where e-CESU proofs are kept.
  // ChefDossierCron: a batch cooker back from a pause is put online by the dossier.
  exports: [ChefDocumentsService, ChefDossierCron, KycStorageService],
})
export class ChefOnboardingModule {}
