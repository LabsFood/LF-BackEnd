import {
  conversationText,
  checkReply,
  healthReply,
  remindersFor,
  type ReplyFacts,
  whenSaid,
} from './reply.rules';
import { touchesHealth } from '../../meal-plans/memory/taste.rules';

const facts: ReplyFacts = {
  clientFirstName: 'Claire',
  booking: {
    startsAt: new Date('2026-12-26T08:00:00Z'),
    dishes: ['Saumon au four', 'Dal de lentilles'],
    menuFrozen: false,
    frozenSince: new Date('2026-12-23T08:00:00Z'),
    chefShops: true,
    listDeadline: new Date('2026-12-25T11:00:00Z'),
  },
};

describe('prepared reply', () => {
  it('says dates the way people do', () => {
    expect(whenSaid(new Date('2026-12-23T08:00:00Z'))).toBe('mercredi 23 décembre à 9 h');
    expect(whenSaid(new Date('2026-12-23T08:30:00Z'))).toBe(
      'mercredi 23 décembre à 9 h 30',
    );
  });

  it('keeps allergies and health away from the model', () => {
    for (const text of [
      'Mon fils est allergique aux arachides',
      'Le menu est sans gluten ?',
      'Je suis enceinte, est-ce que le saumon est bien cuit ?',
    ]) {
      expect(touchesHealth(text)).toBe(true);
    }
    expect(touchesHealth('On peut remplacer le saumon par du cabillaud ?')).toBe(false);
    expect(touchesHealth('Vous avez bien mon adresse ?')).toBe(false);
    const reply = healthReply(facts);
    expect(reply).toContain('Bonjour Claire');
    expect(checkReply(reply, '')).toBe(reply);
  });

  it('reminds of the freeze only when the message is about the menu', () => {
    expect(remindersFor('On peut remplacer le dal ?', facts)).toEqual([
      'Le menu peut encore changer jusqu’à mercredi 23 décembre à 9 h, ensuite il est figé.',
    ]);
    expect(remindersFor('Merci beaucoup, à jeudi !', facts)).toEqual([]);
    const frozen = { ...facts, booking: { ...facts.booking!, menuFrozen: true } };
    expect(remindersFor('On peut changer un plat ?', frozen)[0]).toContain(
      'est figé depuis',
    );
  });

  it('reminds of who shops', () => {
    expect(remindersFor('Vous avez la liste des courses ?', facts)[0]).toContain(
      'vendredi 25 décembre à 12 h',
    );
    const client = { ...facts, booking: { ...facts.booking!, chefShops: false } };
    expect(remindersFor('Qui fait les courses ?', client)[0]).toContain('le client');
  });

  it('refuses a draft with a contact, an invented price or a promise', () => {
    expect(checkReply('Appelez-moi au 06 12 34 56 78', '')).toBeNull();
    expect(checkReply('Ce sera 20 € de plus.', 'Combien en plus ?')).toBeNull();
    expect(checkReply('Oui, 20 € comme prévu.', 'Donc 20 euros ?')).not.toBeNull();
    expect(checkReply('Je vous garantis l’absence de traces.', '')).toBeNull();
    expect(checkReply('', '')).toBeNull();
    expect(checkReply('Bonjour Claire, avec plaisir !', '')).toBe(
      'Bonjour Claire, avec plaisir !',
    );
  });
});

describe('conversationText', () => {
  it('gives the model no message on an allergy or somebody’s health', () => {
    const text = conversationText([
      { mine: false, body: 'Ma fille est allergique aux noix' },
      { mine: true, body: 'Merci, c’est\nnoté' },
    ]);
    expect(text).toBe('Client : (message non transmis)\nVous : Merci, c’est noté');
  });
});
