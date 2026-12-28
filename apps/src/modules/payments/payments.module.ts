import { Module } from '@nestjs/common';

import { ChefOnboardingModule } from '../chef-onboarding/chef-onboarding.module';
import { EInvoicingModule } from '../einvoicing/einvoicing.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { UsersModule } from '../users/users.module';
import {
  AdminUrssafController,
  BookingPaymentsController,
} from './booking-payments.controller';
import { BookingPaymentsService } from './booking-payments.service';
import { CesuPaymentsController, PublicCesuController } from './cesu-payments.controller';
import { AdminChefTransactionsController } from './chef-transactions.controller';
import { ChefTransactionsService } from './chef-transactions.service';
import { CesuPaymentsService } from './cesu-payments.service';
import { CommissionDebitsService } from './commission-debits.service';
import { CommissionInvoicesController } from './commission-invoices.controller';
import { FiscalAttestationsController } from './fiscal-attestations.controller';
import { FiscalAttestationsService } from './fiscal-attestations.service';
import { PaymentInvoicesController } from './payment-invoices.controller';
import { PaymentInvoicesService } from './payment-invoices.service';
import { PaymentIncidentsController } from './payment-incidents.controller';
import { PaymentIncidentsService } from './payment-incidents.service';
import { PaymentsController } from './payments.controller';
import { CancellationFeesService } from './cancellation-fees.service';
import { PaymentsService } from './payments.service';
import {
  AdminChefPayoutsController,
  ChefPayoutStatementsController,
  ChefOwnPayoutsController,
} from './payouts/chef-payouts.controller';
import { PayoutStatementsService } from './payouts/payout-statements.service';
import { BankReconciliationService } from './payouts/bank-reconciliation.service';
import { AccountingExportService } from './payouts/accounting-export.service';
import { ChefPayoutsCron } from './payouts/chef-payouts.cron';
import { ChefPayoutsService } from './payouts/chef-payouts.service';
import { SepaMandatesController } from './sepa-mandates.controller';
import { SepaMandatesService } from './sepa-mandates.service';
import { StripeConnectController } from './stripe-connect.controller';
import { StripeConnectService } from './stripe-connect.service';
import { BankAccountMailer } from './bank-accounts/bank-account.mailer';
import {
  AdminChefBankAccountController,
  ChefBankAccountController,
} from './bank-accounts/chef-bank-accounts.controller';
import { ChefBankAccountsService } from './bank-accounts/chef-bank-accounts.service';
import { UrssafApiClient } from './urssaf-api.client';
import { UrssafCallJournal } from './urssaf-call-journal';
import { AdminUrssafClientActionsController } from './urssaf-client-actions.controller';
import { UrssafClientActionsService } from './urssaf-client-actions.service';
import { AdminUrssafTrackingController } from './urssaf-tracking.controller';
import { UrssafTrackingService } from './urssaf-tracking.service';
import { UrssafGateway } from './urssaf.gateway';
import { UrssafPaymentRequestsService } from './urssaf-payment-requests.service';
import { UrssafRegistrationService } from './urssaf-registration.service';
import {
  AdminUrssafClientDossiersController,
  AdminUrssafDossiersController,
  UrssafDossiersController,
} from './urssaf-dossiers.controller';
import { UrssafDossiersService } from './urssaf-dossiers.service';
import { AdminSessionInvoicesController } from './session-invoices.controller';
import { SessionInvoicesService } from './session-invoices.service';

/**
 * Everything that touches money: card payments, prefinanced CESU, the URSSAF
 * immediate advance (simulated, behind `UrssafGateway`), the platform
 * commission and its SEPA direct debit, the chef's Stripe Connect account, and the
 * commission mandate. `StripeService` arrives through the `@Global()`
 * IntegrationsModule, so no import is needed for it.
 *
 * The chef's SAP declaration lives in `UsersModule` instead — it is self-declared
 * profile data, like the chef profile itself, and carries no Stripe secrets.
 */
@Module({
  // ChefOnboardingModule lends its private-bucket storage to the e-CESU proofs and
  // the clients' sealed URSSAF dossiers.
  imports: [UsersModule, NotificationsModule, ChefOnboardingModule, EInvoicingModule],
  controllers: [
    PaymentsController,
    BookingPaymentsController,
    AdminUrssafController,
    UrssafDossiersController,
    AdminUrssafDossiersController,
    AdminUrssafClientDossiersController,
    AdminChefTransactionsController,
    PublicCesuController,
    CesuPaymentsController,
    CommissionInvoicesController,
    StripeConnectController,
    SepaMandatesController,
    FiscalAttestationsController,
    PaymentInvoicesController,
    PaymentIncidentsController,
    AdminSessionInvoicesController,
    AdminChefPayoutsController,
    ChefPayoutStatementsController,
    ChefOwnPayoutsController,
    ChefBankAccountController,
    AdminChefBankAccountController,
    AdminUrssafTrackingController,
    AdminUrssafClientActionsController,
  ],
  providers: [
    PaymentsService,
    PaymentIncidentsService,
    CancellationFeesService,
    BookingPaymentsService,
    UrssafApiClient,
    UrssafCallJournal,
    UrssafTrackingService,
    UrssafClientActionsService,
    UrssafGateway,
    UrssafDossiersService,
    UrssafRegistrationService,
    UrssafPaymentRequestsService,
    ChefTransactionsService,
    CesuPaymentsService,
    CommissionDebitsService,
    StripeConnectService,
    SepaMandatesService,
    FiscalAttestationsService,
    PaymentInvoicesService,
    SessionInvoicesService,
    ChefPayoutsService,
    ChefPayoutsCron,
    AccountingExportService,
    BankReconciliationService,
    PayoutStatementsService,
    ChefBankAccountsService,
    BankAccountMailer,
  ],
  exports: [
    PaymentsService,
    PaymentIncidentsService,
    CancellationFeesService,
    BookingPaymentsService,
    CesuPaymentsService,
    CommissionDebitsService,
    StripeConnectService,
    ChefPayoutsService,
    SepaMandatesService,
  ],
})
export class PaymentsModule {}
