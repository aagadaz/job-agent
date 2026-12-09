import { and, asc, desc, eq, gte, isNull, sql } from 'drizzle-orm';
import { db } from './client';
import { applyPacks, cvs, offers, profiles, userOffers } from './schema';
import { noApplication } from './feed-status';

// Requêtes de l'onglet « À envoyer ». Règle d'or inchangée : TOUT est filtré par userId.

type PackStatus = 'ready' | 'sent' | 'skipped' | 'error';
type Tailoring = NonNullable<typeof applyPacks.$inferSelect['tailoring']>;

/** Offre « encore d'actualité » : pas écartée, pas supprimée du fil, pas signalée fermée, pas postulée. */
const stillOpen = and(eq(userOffers.rejected, false), isNull(userOffers.dismissedAt), isNull(offers.closedAt), noApplication);

/**
 * Offres à préparer : note ≥ seuil, toujours ouvertes, sans candidature ni préparation.
 * Les meilleures d'abord, puis les plus récentes.
 */
export async function packCandidates(userId: string, threshold: number, limit: number, onlyOfferId?: string) {
  return db
    .select({
      offerId: offers.id, title: offers.title, company: offers.company, location: offers.location,
      description: offers.description, qualifications: offers.qualifications,
      strengths: userOffers.strengths, missingSkills: userOffers.missingSkills,
      score: userOffers.score, coverLetter: userOffers.coverLetter,
    })
    .from(userOffers)
    .innerJoin(offers, eq(offers.id, userOffers.offerId))
    .leftJoin(applyPacks, and(eq(applyPacks.userId, userOffers.userId), eq(applyPacks.offerId, userOffers.offerId)))
    .where(and(
      eq(userOffers.userId, userId), stillOpen, isNull(applyPacks.offerId),
      // Une offre précise (« Réessayer ») : préparée même sous le seuil, c'est un choix explicite
      onlyOfferId ? eq(userOffers.offerId, onlyOfferId) : gte(userOffers.score, threshold),
    ))
    .orderBy(desc(userOffers.score), desc(userOffers.createdAt))
    .limit(limit);
}

/** Nombre d'offres au-dessus du seuil pas encore préparées (bouton « Préparer maintenant »). */
export async function countPackCandidates(userId: string, threshold: number): Promise<number> {
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` })
    .from(userOffers)
    .innerJoin(offers, eq(offers.id, userOffers.offerId))
    .leftJoin(applyPacks, and(eq(applyPacks.userId, userOffers.userId), eq(applyPacks.offerId, userOffers.offerId)))
    .where(and(eq(userOffers.userId, userId), gte(userOffers.score, threshold), stillOpen, isNull(applyPacks.offerId)));
  return n;
}

export async function getApplySettings(userId: string) {
  const [row] = await db.select({ threshold: profiles.applyThreshold, answers: profiles.applyAnswers })
    .from(profiles).where(eq(profiles.userId, userId));
  return row ?? { threshold: 50, answers: {} as Record<string, string> };
}

export async function saveApplySettings(userId: string, threshold: number, answers: Record<string, string>) {
  await db.update(profiles).set({ applyThreshold: threshold, applyAnswers: answers, updatedAt: new Date() })
    .where(eq(profiles.userId, userId));
}

/** Les CV de l'utilisateur (sans le fichier) pour choisir celui de la bonne langue. */
export async function cvChoices(userId: string) {
  return db
    .select({ id: cvs.id, lang: cvs.lang, text: cvs.text, fileName: cvs.fileName, active: sql<boolean>`${cvs.id} = ${profiles.activeCvId}` })
    .from(cvs)
    .leftJoin(profiles, eq(profiles.userId, cvs.userId))
    .where(eq(cvs.userId, userId))
    .orderBy(desc(cvs.createdAt));
}

export async function getCvBytes(userId: string, cvId: string) {
  const [row] = await db.select({ fileName: cvs.fileName, fileData: cvs.fileData, name: cvs.name })
    .from(cvs).where(and(eq(cvs.userId, userId), eq(cvs.id, cvId)));
  return row?.fileData ? { fileName: row.fileName ?? 'cv', data: row.fileData, name: row.name } : null;
}

/** Enregistre (ou remplace) la préparation d'une offre. */
export async function savePack(userId: string, offerId: string, pack: {
  status: PackStatus; lang: 'fr' | 'en'; cvId: string | null; tailoring: Tailoring | null; error?: string | null;
}) {
  const values = { ...pack, error: pack.error ?? null, updatedAt: new Date() };
  await db.insert(applyPacks).values({ userId, offerId, ...values })
    .onConflictDoUpdate({ target: [applyPacks.userId, applyPacks.offerId], set: values });
}

export async function setPackStatus(userId: string, offerId: string, status: PackStatus): Promise<boolean> {
  const rows = await db.update(applyPacks).set({ status, updatedAt: new Date() })
    .where(and(eq(applyPacks.userId, userId), eq(applyPacks.offerId, offerId)))
    .returning({ offerId: applyPacks.offerId });
  return rows.length === 1;
}

/** « Annuler les reformulations » : le CV revient à tes puces d'origine (titre et compétences gardés). */
export async function clearPackRewrites(userId: string, offerId: string): Promise<boolean> {
  const rows = await db.update(applyPacks)
    .set({ tailoring: sql`jsonb_set(${applyPacks.tailoring}, '{bullets}', '[]'::jsonb)`, updatedAt: new Date() })
    .where(and(eq(applyPacks.userId, userId), eq(applyPacks.offerId, offerId), sql`${applyPacks.tailoring} is not null`))
    .returning({ offerId: applyPacks.offerId });
  return rows.length === 1;
}

/** Retire une préparation (pour la refaire). */
export async function deletePack(userId: string, offerId: string): Promise<void> {
  await db.delete(applyPacks).where(and(eq(applyPacks.userId, userId), eq(applyPacks.offerId, offerId)));
}

/**
 * La pile « À envoyer » : préparations prêtes (ou en échec, pour réessayer) dont l'offre est
 * toujours d'actualité. Une offre passée en « Postulé » ailleurs (fil, Candidatures) en sort
 * d'elle-même grâce à `stillOpen` : pas de double suivi à tenir.
 */
export async function listPacks(userId: string) {
  return db
    .select({
      offerId: offers.id, title: offers.title, company: offers.company, location: offers.location,
      url: offers.url, source: offers.source, score: userOffers.score, coverLetter: userOffers.coverLetter,
      status: applyPacks.status, lang: applyPacks.lang, cvId: applyPacks.cvId, cvName: cvs.name, cvFileName: cvs.fileName,
      tailoring: applyPacks.tailoring, error: applyPacks.error, preparedAt: applyPacks.updatedAt,
    })
    .from(applyPacks)
    .innerJoin(userOffers, and(eq(userOffers.userId, applyPacks.userId), eq(userOffers.offerId, applyPacks.offerId)))
    .innerJoin(offers, eq(offers.id, applyPacks.offerId))
    .leftJoin(cvs, eq(cvs.id, applyPacks.cvId))
    .where(and(eq(applyPacks.userId, userId), sql`${applyPacks.status} in ('ready', 'error')`, stillOpen))
    .orderBy(asc(sql`${applyPacks.status} = 'error'`), desc(userOffers.score), desc(applyPacks.updatedAt));
}

export async function countReadyPacks(userId: string): Promise<number> {
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` })
    .from(applyPacks)
    .innerJoin(userOffers, and(eq(userOffers.userId, applyPacks.userId), eq(userOffers.offerId, applyPacks.offerId)))
    .innerJoin(offers, eq(offers.id, applyPacks.offerId))
    .where(and(eq(applyPacks.userId, userId), eq(applyPacks.status, 'ready'), stillOpen));
  return n;
}

/** Ce qu'il faut pour générer le CV d'une préparation (téléchargement). */
export async function getPackForDownload(userId: string, offerId: string) {
  const [row] = await db
    .select({ company: offers.company, title: offers.title, cvId: applyPacks.cvId, tailoring: applyPacks.tailoring })
    .from(applyPacks)
    .innerJoin(offers, eq(offers.id, applyPacks.offerId))
    .where(and(eq(applyPacks.userId, userId), eq(applyPacks.offerId, offerId)));
  return row ?? null;
}
