import { and, count, desc, eq, gte, isNull, sql } from 'drizzle-orm';
import { db } from './client';
import { offers, runs, userOffers } from './schema';

/** Compteurs écrits par le worker à chaque exécution. Tous facultatifs : un run qui
 *  échoue tôt n'en remplit qu'une partie. */
export interface RunStats {
  fetched?: number;
  afterFilters?: number;
  new?: number;
  kept?: number;
  rejected?: number;
  scoreFailed?: number;
}

export interface RunPoint {
  id: string;
  status: 'running' | 'success' | 'error';
  startedAt: Date;
  seconds: number | null;
  stats: RunStats | null;
  error: string | null;
}

/** Les N derniers runs, du plus ancien au plus récent (sens de lecture d'un graphique). */
export async function recentRuns(userId: string, limit = 14): Promise<RunPoint[]> {
  const rows = await db
    .select({
      id: runs.id,
      status: runs.status,
      startedAt: runs.startedAt,
      // epoch renvoie des secondes en nombre flottant ; null tant que le run tourne
      seconds: sql<number | null>`extract(epoch from (${runs.finishedAt} - ${runs.startedAt}))::int`,
      stats: runs.stats,
      error: runs.error,
    })
    .from(runs)
    .where(eq(runs.userId, userId))
    .orderBy(desc(runs.startedAt))
    .limit(limit);
  return rows.reverse() as RunPoint[];
}

/** Santé sur une fenêtre glissante : combien de runs, combien ont échoué. */
export async function runHealth(userId: string, days = 30) {
  const since = new Date(Date.now() - days * 86_400_000);
  const [row] = await db
    .select({
      total: count(),
      failed: sql<number>`count(*) filter (where ${runs.status} = 'error')::int`,
      lastSuccess: sql<Date | null>`max(${runs.startedAt}) filter (where ${runs.status} = 'success')`,
    })
    .from(runs)
    .where(and(eq(runs.userId, userId), gte(runs.startedAt, since)));
  return row;
}

/** Part des offres du fil que la notation n'a pas pu noter. */
export async function scoringHealth(userId: string) {
  const [row] = await db
    .select({
      total: count(),
      unscored: sql<number>`count(*) filter (where ${userOffers.score} is null)::int`,
    })
    .from(userOffers)
    .where(eq(userOffers.userId, userId));
  return row;
}

/** D'où viennent les offres récentes. Une source qui disparaît de cette liste est en panne. */
export async function offersBySource(userId: string, days = 30) {
  const since = new Date(Date.now() - days * 86_400_000);
  return db
    .select({ source: offers.source, n: count() })
    .from(userOffers)
    .innerJoin(offers, eq(offers.id, userOffers.offerId))
    .where(and(eq(userOffers.userId, userId), gte(offers.fetchedAt, since)))
    .groupBy(offers.source)
    .orderBy(desc(count()));
}

/** Les derniers échecs, avec leur message. */
export async function recentErrors(userId: string, limit = 5) {
  return db
    .select({ id: runs.id, startedAt: runs.startedAt, error: runs.error })
    .from(runs)
    .where(and(eq(runs.userId, userId), eq(runs.status, 'error')))
    .orderBy(desc(runs.startedAt))
    .limit(limit);
}