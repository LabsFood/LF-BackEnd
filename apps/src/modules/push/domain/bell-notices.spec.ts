import { bellNotice, teamBellNotice } from './bell-notices';

const at = (type: string) => ({ type, subjectId: 'abc' });

describe('bellNotice', () => {
  it('opens a shared notice in the space of the reader', () => {
    expect(bellNotice(at('booking.cancelled'), 'client')?.notice.url).toBe(
      '/espace-client/commandes/abc',
    );
    expect(bellNotice(at('booking.cancelled'), 'chef')?.notice.url).toBe(
      '/espace-chef/prestations?prestation=abc',
    );
  });

  it('says nothing of an allergy on a locked screen', () => {
    for (const type of ['allergy.conflict', 'mission.allergy_conflict']) {
      const { title, body } = bellNotice(at(type), 'chef')!.notice;
      expect(`${title} ${body}`).not.toMatch(/allerg/i);
    }
    expect(bellNotice(at('allergy.to_declare'), 'client')).toBeNull();
  });

  it('leaves in the bell what the phone already says, and what it does not know', () => {
    for (const type of [
      'booking.accepted',
      'shopping_list.marks_updated',
      'constructor',
    ]) {
      expect(bellNotice(at(type), 'client')).toBeNull();
      expect(teamBellNotice(at(type))).toBeNull();
    }
  });
});
