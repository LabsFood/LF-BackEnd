import { documentsToRenew, orderTasks, task } from './today.rules';

const now = new Date('2026-12-22T09:00:00Z');
const inHours = (hours: number) => new Date(now.getTime() + hours * 3_600_000);

describe('today', () => {
  it('puts what is due within a day first, then what a client waits for', () => {
    const tasks = orderTasks(
      [
        task('renew_document', { dueAt: inHours(5) }),
        task('price_quote'),
        task('answer_messages', { count: 2 }),
        task('send_list', { dueAt: inHours(8) }),
        task('submit_receipts', { dueAt: inHours(-3) }),
      ],
      now,
    );
    expect(tasks.map((one) => [one.kind, one.urgent])).toEqual([
      ['submit_receipts', true],
      ['send_list', true],
      ['answer_messages', false],
      ['price_quote', false],
      ['renew_document', false],
    ]);
  });

  it('asks for a document again near its end, on its latest version only', () => {
    const day = (days: number) => inHours(days * 24);
    const rows = [
      { type: 'identity', status: 'expired', version: 1, expiresOn: day(-3) },
      { type: 'identity', status: 'valid', version: 2, expiresOn: day(900) },
      { type: 'rc_pro', status: 'expiring', version: 1, expiresOn: day(30) },
      { type: 'vigilance', status: 'valid', version: 1, expiresOn: day(90) },
      { type: 'haccp', status: 'rejected', version: 1, expiresOn: null },
      { type: 'ddpp', status: 'submitted', version: 1, expiresOn: null },
    ];
    expect(documentsToRenew(rows, now).map((row) => row.type)).toEqual([
      'rc_pro',
      'haccp',
    ]);
  });
});
