import { eachDue } from './each-due';

describe('eachDue', () => {
  const rows = ['a', 'b', 'c', 'd', 'e'].map((id) => ({ id }));
  const read = jest.fn(
    async ({ after, take }: { after?: { gt: string }; take: number }) =>
      rows.filter((r) => !after || r.id > after.gt).slice(0, take),
  );

  it('reaches the rows behind the ones that wait or fail', async () => {
    const failed: string[] = [];
    const done = await eachDue(
      read,
      async ({ id }) => {
        if (id === 'b') throw new Error('Stripe is silent');
        return id > 'c';
      },
      (_error, row) => failed.push(row.id),
      2,
    );
    expect(done).toBe(2);
    expect(failed).toEqual(['b']);
    expect(read).toHaveBeenCalledTimes(3);
  });
});
