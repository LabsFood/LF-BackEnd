import { drainBackground, trackWork } from './background';

describe('drainBackground', () => {
  it('waits for the work under way, and for what it starts in turn', async () => {
    const done: string[] = [];
    const later = (name: string, ms: number) =>
      new Promise<void>((resolve) =>
        setTimeout(() => {
          done.push(name);
          resolve();
        }, ms),
      );
    void trackWork(later('email', 5).then(() => void trackWork(later('audit', 5))));
    await drainBackground(1000);
    expect(done).toEqual(['email', 'audit']);
  });

  it('gives up at the deadline, and never fails on a refused work', async () => {
    trackWork(Promise.reject(new Error('refused'))).catch(() => undefined);
    let release = () => {};
    void trackWork(new Promise<void>((resolve) => (release = resolve)));
    const started = Date.now();
    await drainBackground(30);
    expect(Date.now() - started).toBeLessThan(500);
    release();
  });
});
