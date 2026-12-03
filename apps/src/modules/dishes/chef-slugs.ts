import { Prisma } from '../../generated/prisma/client';
import type { PrismaService } from '../../prisma/prisma.service';
import { chefSlugBase, freeSlug, namesOf } from './domain/city-pages.rules';

/**
 * Gives each of these chef profiles its public slug if it has none yet, and
 * returns every slug by profile id. The candidature's names come first; a
 * profile created by hand falls back on its display name. Idempotent: a slug,
 * once taken, never changes.
 */
export async function ensureChefSlugs(
  prisma: PrismaService,
  chefs: { id: string; displayName: string; publicSlug: string | null }[],
): Promise<Map<string, string>> {
  const slugs = new Map<string, string>();
  const missing = chefs.filter((chef) => {
    if (chef.publicSlug) slugs.set(chef.id, chef.publicSlug);
    return !chef.publicSlug;
  });
  if (missing.length === 0) return slugs;

  const [applications, takenRows] = await Promise.all([
    prisma.chefApplication.findMany({
      where: { chefProfileId: { in: missing.map((chef) => chef.id) } },
      select: { chefProfileId: true, firstName: true, lastName: true },
    }),
    prisma.chefProfile.findMany({
      where: { publicSlug: { not: null } },
      select: { publicSlug: true },
    }),
  ]);
  const taken = new Set(takenRows.map((row) => row.publicSlug!));

  for (const chef of missing) {
    const application = applications.find((row) => row.chefProfileId === chef.id);
    const names = application
      ? { first: application.firstName, last: application.lastName }
      : namesOf(chef.displayName);
    // Two requests may name two chefs alike at once: the unique index refuses
    // the second, which takes the next number.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const slug = freeSlug(chefSlugBase(names.first, names.last), taken);
      try {
        const row = await prisma.chefProfile.updateMany({
          where: { id: chef.id, publicSlug: null },
          data: { publicSlug: slug },
        });
        if (row.count === 0) {
          const current = await prisma.chefProfile.findUnique({
            where: { id: chef.id },
            select: { publicSlug: true },
          });
          if (current?.publicSlug) slugs.set(chef.id, current.publicSlug);
        } else {
          slugs.set(chef.id, slug);
        }
        taken.add(slug);
        chef.publicSlug = slugs.get(chef.id) ?? null;
        break;
      } catch (error) {
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === 'P2002'
        ) {
          taken.add(slug);
          continue;
        }
        throw error;
      }
    }
  }
  return slugs;
}
