import { moveAndTell } from './move-and-tell';

describe('moveAndTell', () => {
  const setup = (count: number) => {
    const tx = { booking: { updateMany: jest.fn().mockResolvedValue({ count }) } };
    const prisma = {
      $transaction: jest.fn((work: (t: typeof tx) => unknown) => work(tx)),
    };
    const notify = jest.fn().mockResolvedValue(undefined);
    const move = moveAndTell(prisma as never, { notify } as never, {
      where: { id: 'b1', status: 'pending' },
      data: { status: 'cancelled' },
      tell: [
        { userId: 'client', type: 'booking.cancelled' },
        { userId: 'chef', type: 'booking.cancelled' },
      ],
    });
    return { tx, notify, move };
  };

  it('writes the notices in the transaction of the change', async () => {
    const { tx, notify, move } = setup(1);
    expect(await move).toBe(true);
    expect(notify.mock.calls.map(([user, , , db]) => [user, db])).toEqual([
      ['client', tx],
      ['chef', tx],
    ]);
  });

  it('tells nobody when someone else moved the booking first', async () => {
    const { notify, move } = setup(0);
    expect(await move).toBe(false);
    expect(notify).not.toHaveBeenCalled();
  });
});
