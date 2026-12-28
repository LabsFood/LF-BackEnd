import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { BrevoService } from '../../../integrations/brevo.service';
import { PushService } from '../../push/push.service';

const firstName = (fullName: string | null | undefined) =>
  fullName?.trim().split(/\s+/)[0] ?? '';

/**
 * The e-mails of the RIB. Best-effort, like every Brevo send: an unset template id
 * or an outage is logged and never undoes the deposit or the decision. They carry the
 * last four digits only, never the IBAN.
 */
@Injectable()
export class BankAccountMailer {
  private readonly site: string;
  private readonly adminSite: string;
  private readonly adminEmail?: string;

  constructor(
    private readonly brevo: BrevoService,
    config: ConfigService,
    private readonly push: PushService,
  ) {
    this.site = config
      .get<string>('chefOnboarding.publicSiteUrl', 'https://batchcooking.labsfood.fr')
      .replace(/\/$/, '');
    this.adminSite = config
      .get<string>('contact.adminSiteUrl', 'https://admin.labsfood.fr')
      .replace(/\/$/, '');
    this.adminEmail = config.get<string>('contact.notificationEmail') || undefined;
  }

  /** To the chef, on every deposit: the alarm if someone else changed their account. */
  saved(input: {
    to: { email: string; name: string | null };
    ibanCountry: string;
    ibanLast4: string;
    replaced: boolean;
  }) {
    return this.brevo.sendTemplate({
      templateId: this.brevo.templates.bankAccountSaved,
      to: { email: input.to.email, name: input.to.name ?? undefined },
      label: 'bank-account-saved',
      params: {
        firstName: firstName(input.to.name),
        account: `${input.ibanCountry} •••• ${input.ibanLast4}`,
        replaced: input.replaced,
        remunerationUrl: `${this.site}/espace-chef/remuneration#rib`,
      },
    });
  }

  /** To the chef: the RIB was refused, with the admin's reason. */
  rejected(input: { to: { email: string; name: string | null }; reason: string }) {
    return this.brevo.sendTemplate({
      templateId: this.brevo.templates.bankAccountRejected,
      to: { email: input.to.email, name: input.to.name ?? undefined },
      label: 'bank-account-rejected',
      params: {
        firstName: firstName(input.to.name),
        reason: input.reason,
        remunerationUrl: `${this.site}/espace-chef/remuneration#rib`,
      },
    });
  }

  /** To the team: a RIB waits for its check. */
  toReview(input: { chefProfileId: string; chefName: string }) {
    this.push.tellTeam('todo', {
      title: 'À traiter',
      body: 'Un RIB de batch cooker est à vérifier.',
      url: `/transactions?volet=versements&chef=${input.chefProfileId}`,
      tag: `rib-${input.chefProfileId}`,
    });
    if (!this.adminEmail) return Promise.resolve({ sent: false });
    return this.brevo.sendTemplate({
      templateId: this.brevo.templates.bankAccountToReviewAdmin,
      to: { email: this.adminEmail },
      label: 'bank-account-to-review-admin',
      params: {
        chefName: input.chefName,
        adminUrl: `${this.adminSite}/transactions?volet=versements&chef=${input.chefProfileId}`,
      },
    });
  }
}
