import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { stackOf } from '../../common/logging/app-logger';
import { BrevoService } from '../../integrations/brevo.service';
import { PrismaService } from '../../prisma/prisma.service';
import { MessagingService } from '../messaging/services/messaging.service';
import { NotificationsService } from '../notifications/notifications.service';

/**
 * The events nobody must miss (MajorD 06/12): the bell alone let a batch cooker go
 * shopping for groceries the client had cancelled. Each one now goes out on the bell
 * **and** by email, and the ones both people must see where they talk also leave a
 * dated line from Lab's Food in their thread.
 */
export type CriticalAlert =
  | 'groceries.cancelled'
  | 'booking.cancelled'
  | 'booking.withdrawn'
  | 'booking.meal_replaced';

export type AlertActor = 'client' | 'chef' | 'admin' | 'system';

export interface AlertContext {
  /** Who did it, for the wording: « votre client », « Lab's Food »… */
  by?: AlertActor;
  /** `booking.cancelled`: nobody cancelled it, it was not paid within the 72 h. */
  unpaid?: boolean;
  /** `booking.meal_replaced`: the dish taken off and the one put in its place. */
  mealFrom?: string;
  mealTo?: string;
}

interface Copy {
  subject: string;
  title: string;
  message: string;
  note?: string;
  ctaLabel: string;
  /** The line left in the client ↔ batch cooker thread, if any. */
  thread?: string;
}

const WHEN = new Intl.DateTimeFormat('fr-FR', {
  timeZone: 'Europe/Paris',
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  hour: '2-digit',
  minute: '2-digit',
});
const NOW = new Intl.DateTimeFormat('fr-FR', {
  timeZone: 'Europe/Paris',
  day: 'numeric',
  month: 'long',
  hour: '2-digit',
  minute: '2-digit',
});

const firstName = (fullName: string | null | undefined) =>
  fullName?.trim().split(/\s+/)[0] ?? '';

/** « Votre client », « Viviane », « Lab's Food »: who acted, as the recipient reads it. */
function actorLabel(
  by: AlertActor | undefined,
  recipient: 'client' | 'chef',
  names: { client: string; chef: string },
): string {
  if (by === 'admin' || by === 'system') return 'Lab’s Food';
  if (by === 'client')
    return recipient === 'chef' ? names.client || 'Votre client' : 'Vous';
  if (by === 'chef')
    return recipient === 'client' ? names.chef || 'Votre batch cooker' : 'Vous';
  return recipient === 'chef' ? names.client || 'Votre client' : 'Lab’s Food';
}

/** The French copy of one alert, for one recipient. Pure: tested on its own. */
export function alertCopy(
  type: CriticalAlert,
  recipient: 'client' | 'chef',
  input: {
    when: string;
    names: { client: string; chef: string };
    at: string;
  } & AlertContext,
): Copy {
  const who = actorLabel(input.by, recipient, input.names);
  switch (type) {
    case 'groceries.cancelled':
      return recipient === 'chef'
        ? {
            subject: 'Courses annulées : ne les faites pas',
            title: 'Les courses sont annulées',
            message: `${who} a annulé les courses de la prestation du ${input.when}. Ne faites pas ces courses : le client achète lui-même les ingrédients de la liste finale.`,
            note: 'La prestation est maintenue : seules les courses sont annulées.',
            ctaLabel: 'Voir la prestation',
            thread: `Courses annulées le ${input.at} : le client fait lui-même les courses de la liste finale. La prestation est maintenue.`,
          }
        : {
            subject: 'Vos courses sont annulées',
            title: 'Vos courses sont annulées',
            message: `${who} a annulé les courses de votre session du ${input.when}. Vous achèterez vous-même les ingrédients de votre liste finale ; rien ne vous sera débité pour les courses.`,
            note: 'Votre session est maintenue.',
            ctaLabel: 'Voir ma session',
          };
    case 'booking.cancelled':
      return {
        subject:
          recipient === 'chef'
            ? 'Une prestation est annulée'
            : 'Votre session est annulée',
        title: recipient === 'chef' ? 'Prestation annulée' : 'Session annulée',
        message: input.unpaid
          ? recipient === 'chef'
            ? `La prestation du ${input.when} n’a pas été réglée par le client dans les 72 h : elle est annulée. Le créneau est de nouveau libre dans votre agenda.`
            : `Votre session du ${input.when} n’a pas été réglée dans les 72 h : elle est annulée et le créneau est libéré. Rien ne vous est débité. Vous pouvez réserver de nouveau quand vous le souhaitez.`
          : recipient === 'chef'
            ? `${who} a annulé la prestation du ${input.when}. Le créneau est de nouveau libre dans votre agenda.`
            : `${who} a annulé votre session du ${input.when}.`,
        note:
          recipient === 'client'
            ? 'Une question ? Écrivez-nous depuis la messagerie de votre espace.'
            : undefined,
        ctaLabel: recipient === 'chef' ? 'Voir mes prestations' : 'Voir mes sessions',
      };
    case 'booking.withdrawn':
      return {
        subject: 'Votre client s’est rétracté',
        title: 'Rétractation du client',
        message: `${input.names.client || 'Votre client'} a exercé son droit de rétractation : la prestation du ${input.when} est annulée. Le créneau est de nouveau libre dans votre agenda.`,
        ctaLabel: 'Voir mes prestations',
      };
    case 'booking.meal_replaced': {
      const swap =
        input.mealFrom && input.mealTo
          ? `« ${input.mealFrom} » par « ${input.mealTo} »`
          : 'un plat';
      return {
        subject: 'Un plat de la prestation a changé',
        title: 'Un plat a été remplacé',
        message: `${input.names.client || 'Votre client'} a remplacé ${swap} pour la prestation du ${input.when}, à cause d’une allergie.`,
        note: 'Revoyez la liste de courses avant d’envoyer sa version finale.',
        ctaLabel: 'Voir la prestation',
        thread: `Plat remplacé le ${input.at} : ${swap} (allergie). La liste de courses est à revoir.`,
      };
    }
  }
}

@Injectable()
export class BookingAlertsService {
  private readonly logger = new Logger(BookingAlertsService.name);
  private readonly site: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    private readonly brevo: BrevoService,
    private readonly messaging: MessagingService,
    config: ConfigService,
  ) {
    this.site = config
      .get<string>('chefOnboarding.publicSiteUrl', 'https://batchcooking.labsfood.fr')
      .replace(/\/$/, '');
  }

  /**
   * Bell, email and, for the events of `alertCopy` that have one, the thread line.
   * Best-effort past the bell: an email or a thread that fails is logged and never
   * undoes what triggered it.
   */
  async alert(
    recipient: 'client' | 'chef',
    type: CriticalAlert,
    bookingId: string,
    context: AlertContext = {},
  ): Promise<void> {
    const booking = await this.prisma.booking.findUnique({
      where: { id: bookingId },
      select: {
        id: true,
        reference: true,
        startsAt: true,
        clientId: true,
        chefProfileId: true,
        client: { select: { fullName: true, email: true } },
        chefProfile: {
          select: {
            userId: true,
            displayName: true,
            user: { select: { fullName: true, email: true } },
          },
        },
      },
    });
    if (!booking) return;
    const to =
      recipient === 'client'
        ? { userId: booking.clientId, ...booking.client }
        : booking.chefProfile
          ? { userId: booking.chefProfile.userId, ...booking.chefProfile.user }
          : null;
    if (!to) return;

    try {
      await this.notifications.notify(to.userId, type, {
        type: 'booking',
        id: booking.id,
      });
    } catch (error) {
      this.logger.error({ event: 'alert.bell_failed', type, bookingId }, stackOf(error));
    }

    const copy = alertCopy(type, recipient, {
      ...context,
      when: WHEN.format(booking.startsAt),
      at: NOW.format(new Date()),
      names: {
        client: firstName(booking.client?.fullName),
        chef: booking.chefProfile?.displayName ?? '',
      },
    });

    if (to.email) {
      await this.brevo
        .sendTemplate({
          templateId: this.brevo.templates.criticalAlert,
          to: { email: to.email, name: to.fullName ?? undefined },
          label: `critical-alert:${type}`,
          params: {
            firstName: firstName(to.fullName),
            subject: copy.subject,
            title: copy.title,
            message: copy.message,
            note: copy.note ?? '',
            reference: booking.reference ?? '',
            when: WHEN.format(booking.startsAt),
            ctaUrl:
              recipient === 'client'
                ? `${this.site}/espace-client/commandes/${booking.id}`
                : `${this.site}/espace-chef/prestations?prestation=${booking.id}`,
            ctaLabel: copy.ctaLabel,
          },
        })
        .catch((error: unknown) =>
          this.logger.error(
            { event: 'alert.email_failed', type, bookingId },
            stackOf(error),
          ),
        );
    }

    if (copy.thread && booking.chefProfileId) {
      await this.messaging
        .postNotice(booking.clientId, booking.chefProfileId, copy.thread)
        .catch((error: unknown) =>
          this.logger.error(
            { event: 'alert.thread_failed', type, bookingId },
            stackOf(error),
          ),
        );
    }
    this.logger.log({ event: 'alert.sent', type, recipient, bookingId });
  }
}
