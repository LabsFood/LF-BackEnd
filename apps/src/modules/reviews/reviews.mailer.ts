import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { BrevoService } from '../../integrations/brevo.service';
import { REASON_LABEL, type HideReason, type ReportReason } from './domain/review.rules';
import { PushService } from '../push/push.service';

const DAY = new Intl.DateTimeFormat('fr-FR', {
  timeZone: 'Europe/Paris',
  dateStyle: 'long',
});

const firstName = (fullName: string | null | undefined) =>
  fullName?.trim().split(/\s+/)[0] ?? '';

/**
 * The e-mails of the reviews. Best-effort, like every Brevo send: an unset template
 * id or an outage is logged and never undoes what triggered it.
 */
@Injectable()
export class ReviewsMailer {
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

  /** To the client: the day after, then on the last day, while they have not reviewed. */
  ask(
    kind: 'invite' | 'reminder',
    input: {
      bookingId: string;
      client: { email: string; fullName: string | null };
      chefName: string;
      prestationDay: Date;
      lastDay: Date;
    },
  ) {
    return this.brevo.sendTemplate({
      templateId:
        kind === 'invite'
          ? this.brevo.templates.reviewInvite
          : this.brevo.templates.reviewLastDay,
      to: { email: input.client.email, name: input.client.fullName ?? undefined },
      label: kind === 'invite' ? 'review-invite' : 'review-last-day',
      params: {
        firstName: firstName(input.client.fullName),
        chefName: input.chefName,
        date: DAY.format(input.prestationDay),
        lastDay: DAY.format(input.lastDay),
        reviewUrl: `${this.site}/espace-client/commandes/${input.bookingId}#avis`,
      },
    });
  }

  /** To the team: a batch cooker reported a review. */
  reported(input: {
    reviewId: string;
    chefName: string;
    reason: ReportReason;
    detail: string;
  }) {
    this.push.tellTeam('todo', {
      title: 'À traiter',
      body: 'Un batch cooker a signalé un avis.',
      url: '/avis?etat=reported',
      tag: `review-${input.reviewId}`,
    });
    if (!this.adminEmail) return Promise.resolve({ sent: false });
    return this.brevo.sendTemplate({
      templateId: this.brevo.templates.reviewReportedAdmin,
      to: { email: this.adminEmail },
      label: 'review-reported-admin',
      params: {
        chefName: input.chefName,
        reason: REASON_LABEL[input.reason],
        detail: input.detail,
        adminUrl: `${this.adminSite}/avis?etat=reported`,
      },
    });
  }

  /** To the batch cooker who reported it, and to its author: what the team decided. */
  decision(
    to: 'chef' | 'author',
    input: {
      person: { email: string; fullName: string | null };
      chefName: string;
      hidden: boolean;
      reason: HideReason | null;
      note: string | null;
    },
  ) {
    return this.brevo.sendTemplate({
      templateId:
        to === 'chef'
          ? this.brevo.templates.reviewDecisionChef
          : this.brevo.templates.reviewDecisionAuthor,
      to: { email: input.person.email, name: input.person.fullName ?? undefined },
      label: to === 'chef' ? 'review-decision-chef' : 'review-decision-author',
      params: {
        firstName: firstName(input.person.fullName),
        chefName: input.chefName,
        hidden: input.hidden,
        reason: input.reason ? REASON_LABEL[input.reason] : '',
        note: input.note ?? '',
        spaceUrl:
          to === 'chef'
            ? `${this.site}/espace-chef/avis`
            : `${this.site}/espace-client/commandes`,
        rulesUrl: `${this.site}/faq#avis-controles`,
      },
    });
  }
}
