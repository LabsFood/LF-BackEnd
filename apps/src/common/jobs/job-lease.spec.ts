import type { PrismaService } from '../../prisma/prisma.service';
import { withJobLease } from './job-lease';

/** The `job_leases` table, reduced to who holds what and until when. */
function fakePrisma() {
  const rows = new Map<string, { holder: string; until: number }>();
  let now = 0;
  return {
    advance: (ms: number) => (now += ms),
    held: (name: string) => rows.has(name),
    prisma: {
      $queryRaw: jest.fn(
        async (_sql: unknown, name: string, holder: string, ms: number) => {
          const row = rows.get(name);
          if (row && row.until >= now) return [];
          rows.set(name, { holder, until: now + ms });
          return [{ name }];
        },
      ),
      $executeRaw: jest.fn(async (_sql: unknown, name: string, holder: string) => {
        if (rows.get(name)?.holder === holder) rows.delete(name);
        return 1;
      }),
    } as unknown as PrismaService,
  };
}

describe('withJobLease', () => {
  it('runs the job once when two replicas fire it together', async () => {
    const { prisma } = fakePrisma();
    const work = jest.fn(() => new Promise<string>((r) => setImmediate(() => r('done'))));
    const results = await Promise.all([
      withJobLease(prisma, 'job', 1000, work),
      withJobLease(prisma, 'job', 1000, work),
    ]);
    expect(work).toHaveBeenCalledTimes(1);
    expect(results).toEqual(['done', null]);
  });

  it('gives the lease back, even when the job fails', async () => {
    const { prisma, held } = fakePrisma();
    const failing = withJobLease(prisma, 'job', 1000, () =>
      Promise.reject(new Error('boom')),
    );
    await expect(failing).rejects.toThrow('boom');
    expect(held('job')).toBe(false);
  });

  it('takes over from a replica that died, once its lease has expired', async () => {
    const { prisma, advance } = fakePrisma();
    void withJobLease(prisma, 'job', 1000, () => new Promise(() => undefined));
    await expect(withJobLease(prisma, 'job', 1000, async () => 1)).resolves.toBeNull();
    advance(1001);
    await expect(withJobLease(prisma, 'job', 1000, async () => 1)).resolves.toBe(1);
  });

  it('keeps the result when the lease cannot be given back', async () => {
    const { prisma } = fakePrisma();
    (prisma.$executeRaw as jest.Mock).mockRejectedValue(new Error('db down'));
    await expect(withJobLease(prisma, 'job', 1000, async () => 1)).resolves.toBe(1);
  });
});
