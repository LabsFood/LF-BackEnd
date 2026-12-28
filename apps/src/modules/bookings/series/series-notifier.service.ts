import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { stackOf } from '../../../common/logging/app-logger';
import { BrevoService } from '../../../integrations/brevo.service';
import { NotificationsService } from '../../notifications/notifications.service';
import type { SeriesActor } from '../domain/series.rules';

/** Who a series is between, for its messages. */
export interface SeriesPeople {
  id: string;
  client: { id: string; fullName: string | null; email: string };
  chefProfile: {
    userId: string;
    displayName: string;
    user: { email: string; fullName: string | null };
  };
}

interface Mail {
  to: { email: string; fullName: string | null };
  label: string;
  subject: string;
  title: string;
  message: string;
  note?: string;
  when?: Date;
  ctaUrl: string;
  ctaLabel: string;
}

const WHEN = new Intl.DateTimeFormat('fr-FR', {
  timeZone: 'Europe/Paris',
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  hour: '2-digit',
  minute: '2-digit',
});
const DAY = new Intl.DateTimeFormat('fr-FR', {
  timeZone: 'Europe/Paris',
  weekday: 'long',
  day: 'numeric',
  month: 'long',
});

const firstName = (fullName: string | null) => fullName?.trim().split(/\s+/)[0] ?? '';

/**
 * What the client and the batch cooker are told about a series: the bell, and an e-mail
 * when something is expected of them or when it ends. Best-effort, like every notice: the
 * move it reports stands either way. The e-mails use the general template
 * (`BREVO_TPL_CRITICAL_ALERT`).
 */
@Injectable()
export class SeriesNotifier {
  private readonly logger = new Logger(SeriesNotifier.name);
  private readonly site: string;

  constructor(
    private readonly notifications: NotificationsService,
    private readonly brevo: BrevoService,
    config: ConfigService,
  ) {
    this.site = config
      .get<string>('chefOnboarding.publicSiteUrl', 'https://batchcooking.labsfood.fr')
      .replace(/\/$/, '');
  }

  /** To the client: this session waits for them; `again` on the reminder. */
  async toConfirm(
    series: SeriesPeople,
    date: { id: string; startsAt: Date },
    until: Date,
    again: boolean,
  ) {
    const type = again ? 'booking_series.confirm_reminder' : 'booking_series.to_confirm';
    await this.bell(series.client.id, type, 'booking_series_date', date.id);
    await this.mail({
      ...this.confirmMail(series, date),
      subject: again
        ? 'Dernier rappel : votre prochaine session est à confirmer'
        : 'Votre prochaine session est à confirmer',
      title: 'Votre prochaine session',
      message:
        `Votre créneau avec ${series.chefProfile.displayName} est gardé jusqu’au ` +
        `${DAY.format(until)}. Choisissez vos plats et confirmez la session pour la réserver.`,
      note: 'Sans réponse de votre part, le créneau est libéré, sans frais.',
    });
  }

  /** To the client: the batch cooker offers another date instead of the one confirmed. */
  async dateProposed(
    series: SeriesPeople,
    date: { id: string; startsAt: Date },
    from: Date,
    until: Date,
  ) {
    await this.bell(
      series.client.id,
      'booking_series.date_proposed',
      'booking_series_date',
      date.id,
    );
    await this.mail({
      ...this.confirmMail(series, date),
      subject: `${series.chefProfile.displayName} vous propose une autre date`,
      title: 'Une autre date vous est proposée',
      message:
        `${series.chefProfile.displayName} ne peut pas assurer votre session du ` +
        `${WHEN.format(from)} et vous propose celle-ci. Confirmez-la avant le ` +
        `${DAY.format(until)} si elle vous convient.`,
      note: 'Rien n’a été prélevé.',
    });
  }

  /** To the client, bell only: a slot was freed, or the batch cooker is no longer free. */
  async slotLost(
    series: SeriesPeople,
    date: { id: string },
    why: 'date_unavailable' | 'date_released',
  ) {
    await this.bell(
      series.client.id,
      `booking_series.${why}`,
      'booking_series',
      series.id,
    );
  }

  /** Both sides know that it stops; the client keeps an e-mail of it. */
  async ended(series: SeriesPeople, by: SeriesActor) {
    if (by !== 'chef') {
      await this.bell(
        series.chefProfile.userId,
        'booking_series.ended',
        'booking_series',
        series.id,
      );
    }
    if (by !== 'client') {
      await this.bell(
        series.client.id,
        'booking_series.ended',
        'booking_series',
        series.id,
      );
    }
    const chefName = series.chefProfile.displayName;
    const byChef = by === 'chef';
    await this.mail({
      to: series.client,
      label: 'series-ended',
      subject: byChef
        ? `${chefName} ne peut plus garder votre créneau`
        : 'Vos sessions régulières sont arrêtées',
      title: byChef ? 'Votre créneau n’est plus gardé' : 'Sessions régulières arrêtées',
      message: byChef
        ? `${chefName} ne peut plus garder votre créneau régulier.`
        : `Vos sessions régulières avec ${chefName} sont arrêtées. Les créneaux gardés sont libérés, sans frais.`,
      note: 'Les sessions déjà confirmées sont maintenues.',
      ctaUrl: `${this.site}/espace-client/commandes`,
      ctaLabel: 'Voir mes sessions',
    });
  }

  /** To the batch cooker, bell only. */
  async pauseChanged(series: SeriesPeople, paused: boolean) {
    await this.bell(
      series.chefProfile.userId,
      paused ? 'booking_series.paused' : 'booking_series.resumed',
      'booking_series',
      series.id,
    );
  }

  private confirmMail(series: SeriesPeople, date: { id: string; startsAt: Date }) {
    return {
      to: series.client,
      label: 'series-confirm',
      when: date.startsAt,
      ctaUrl: `${this.site}/espace-client/commandes/confirmer/${date.id}`,
      ctaLabel: 'Confirmer la session',
    };
  }

  private async bell(userId: string, type: string, subject: string, id: string) {
    await this.notifications
      .notify(userId, type, { type: subject, id })
      .catch((error: unknown) =>
        this.logger.error({ event: 'series.bell_failed', type, id }, stackOf(error)),
      );
  }

  private async mail(mail: Mail) {
    await this.brevo
      .sendTemplate({
        templateId: this.brevo.templates.criticalAlert,
        to: { email: mail.to.email, name: mail.to.fullName ?? undefined },
        label: mail.label,
        params: {
          firstName: firstName(mail.to.fullName),
          subject: mail.subject,
          title: mail.title,
          message: mail.message,
          note: mail.note ?? '',
          reference: '',
          when: mail.when ? WHEN.format(mail.when) : '',
          ctaUrl: mail.ctaUrl,
          ctaLabel: mail.ctaLabel,
        },
      })
      .catch((error: unknown) =>
        this.logger.error(
          { event: 'series.mail_failed', label: mail.label },
          stackOf(error),
        ),
      );
  }
}
