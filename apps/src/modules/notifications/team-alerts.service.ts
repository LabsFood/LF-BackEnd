import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { BrevoService } from '../../integrations/brevo.service';
import { PushService } from '../push/push.service';

export interface TeamAlert {
  /** Names the e-mail in the logs. */
  label: string;
  title: string;
  message: string;
  note?: string;
  reference?: string | null;
  /** The page of the console to open, e.g. `/reservations/<id>`. */
  path: string;
}

/**
 * An e-mail to the Lab’s Food team when something waits for them. Best-effort: it never
 * throws, since what it reports has already happened.
 */
@Injectable()
export class TeamAlertsService {
  private readonly logger = new Logger(TeamAlertsService.name);
  private readonly to?: string;
  private readonly site: string;

  constructor(
    private readonly brevo: BrevoService,
    config: ConfigService,
    private readonly push: PushService,
  ) {
    this.to = config.get<string>('contact.notificationEmail') || undefined;
    this.site = config
      .get<string>('contact.adminSiteUrl', 'https://admin.labsfood.fr')
      .replace(/\/+$/, '');
  }

  async send(alert: TeamAlert): Promise<void> {
    // The title alone: a screen others can see never shows an amount nor a reason.
    this.push.tellTeam('todo', {
      title: 'À traiter',
      body: alert.title,
      url: alert.path,
      tag: `${alert.label}-${alert.path}`,
    });
    if (!this.to) return;
    try {
      await this.brevo.sendTemplate({
        templateId: this.brevo.templates.criticalAlert,
        to: { email: this.to },
        label: alert.label,
        params: {
          firstName: 'l’équipe',
          subject: alert.title,
          title: alert.title,
          message: alert.message,
          note: alert.note ?? '',
          reference: alert.reference ?? '',
          when: '',
          ctaUrl: `${this.site}${alert.path}`,
          ctaLabel: 'Ouvrir la console',
        },
      });
    } catch (error) {
      this.logger.error({
        event: 'team_alert.email_failed',
        label: alert.label,
        reason: error instanceof Error ? error.message : 'unknown error',
      });
    }
  }
}
