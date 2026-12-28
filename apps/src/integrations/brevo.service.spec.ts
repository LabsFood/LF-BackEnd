import { Logger } from '@nestjs/common';

import { BrevoService, templateKeyOf } from './brevo.service';

const config = (values: Record<string, unknown>) =>
  ({ get: (key: string, fallback?: unknown) => values[key] ?? fallback }) as never;

describe('BrevoService template ids', () => {
  const realFetch = global.fetch;
  afterEach(() => {
    global.fetch = realFetch;
  });

  it('maps a repo template name to its config key', () => {
    expect(templateKeyOf('BREVO_TPL_BOOKING_REQUEST_CHEF')).toBe('bookingRequestChef');
    expect(templateKeyOf('BREVO_TPL_NEW_MESSAGE')).toBe('newMessage');
    expect(templateKeyOf('Some campaign')).toBeNull();
  });

  it('finds the ids by name at startup; an env var still wins', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        templates: [
          { id: 41, name: 'BREVO_TPL_BOOKING_REQUEST_CHEF' },
          { id: 7, name: 'BREVO_TPL_NEW_MESSAGE' },
          { id: 99, name: 'Newsletter' },
        ],
      }),
    }) as never;
    const brevo = new BrevoService(
      config({ 'brevo.apiKey': 'k', 'brevo.templates': { newMessage: 3 } }),
    );
    await brevo.onModuleInit();
    expect(brevo.templates.bookingRequestChef).toBe(41);
    expect(brevo.templates.newMessage).toBe(3);
  });

  it('starts anyway when Brevo cannot be reached', async () => {
    global.fetch = jest.fn().mockRejectedValue(new Error('down')) as never;
    const brevo = new BrevoService(
      config({ 'brevo.apiKey': 'k', 'brevo.templates': {} }),
    );
    await expect(brevo.onModuleInit()).resolves.toBeUndefined();
    expect(brevo.templates.bookingRequestChef).toBeUndefined();
  });

  it('gives up a send with no answer, and never logs an address', async () => {
    const fetched = jest.fn().mockResolvedValue({
      ok: false,
      status: 400,
      text: async () => '{"message":"sophie@test.fr is not valid"}',
    });
    global.fetch = fetched as never;
    const logged = jest.spyOn(Logger.prototype, 'error').mockImplementation();
    const brevo = new BrevoService(config({ 'brevo.apiKey': 'k' }));
    await brevo.sendTemplate({
      templateId: 1,
      to: { email: 'sophie@test.fr' },
      label: 'essai',
    });
    expect(fetched.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
    expect(JSON.stringify(logged.mock.calls)).not.toContain('sophie');
    logged.mockRestore();
  });

  it('asks nothing without an API key', async () => {
    global.fetch = jest.fn() as never;
    await new BrevoService(config({})).onModuleInit();
    expect(global.fetch).not.toHaveBeenCalled();
  });
});
