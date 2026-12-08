import 'dotenv/config'; // en premier : charge .env avant que les autres modules lisent process.env
import Anthropic from '@anthropic-ai/sdk';
import { pool } from './db/client';
import {
  getActiveUsers, getCompanies, getSeenUrls, upsertOffers, insertUserOffers, startRun, finishRun,
  touchOffers, reconcileFeed,
} from './db/repository';
import { decrypt } from './lib/crypto';
import { rescoreUser } from './rescore';
import { deriveKeywords } from './lib/cv-analyzer';
import { dedupeAcrossSources } from './lib/dedupe';
import { excludeByTitle, includeByTitle, keepInCountries } from './lib/prefilter';
import { COUNTRIES, type SearchArea } from './lib/countries';
import { scoreOffers } from './lib/scorer';
import { preparePacks } from './lib/pack-runner';
import type { JobDetail } from './lib/types';
import { normalizeUrl } from './lib/url';
import { classifyContract, contractWanted } from './lib/contracts';
import { requiredYears, tooMuchExperience } from './lib/experience';
import { mapPool } from './lib/concurrency';
import { getSettings } from './db/settings';
import { searchMode } from './lib/search-mode';
import { fetchAdzunaOffers } from './sources/adzuna';
import { fetchHimalayasOffers } from './sources/himalayas';
import { disabledSources } from './lib/sources';
import { fetchFranceTravailOffers, isFranceTravailConfigured } from './sources/france-travail';
import { fetchCompanyJobs } from './sources/ats';

type ActiveUser = Awaited<ReturnType<typeof getActiveUsers>>[number];

/** Collecte toutes les sources en parallèle. Une source en panne n'empêche pas les autres. */
async function collect(userId: string, keywords: string[], areas: SearchArea[], useAdzuna: boolean, useHimalayas: boolean, contractTypes: string[], seen: Set<string>): Promise<JobDetail[]> {
  const companies = await getCompanies(userId);
  const countries = [...new Set(areas.map(a => a.country))];

  // Adzuna : une recherche par zone, dans la base du pays (s'il en a une)
  if (!useAdzuna) console.log('   · Adzuna désactivé dans le profil : pages carrières uniquement');
  const adzunaTasks = (useAdzuna ? areas : []).flatMap(area => {
    const adzunaCode = COUNTRIES[area.country].adzuna;
    if (!adzunaCode) {
      console.log(`   · Adzuna ne couvre pas ${COUNTRIES[area.country].label} : pages carrières uniquement`);
      return [];
    }
    return [{
      label: `Adzuna ${COUNTRIES[area.country].label}`, // sans la ville : logs potentiellement publics
      run: () => fetchAdzunaOffers(keywords, { country: adzunaCode, location: area.city, contractTypes }),
    }];
  });

  const tasks: { label: string; run: () => Promise<JobDetail[]> }[] = [
    ...adzunaTasks,
    // Himalayas : offres en télétravail ouvertes aux pays des zones (une seule tâche)
    ...(useHimalayas ? [{ label: 'Himalayas (télétravail)', run: () => fetchHimalayasOffers(keywords, countries) }] : []),
    // France Travail : zones en France uniquement, si l'accès API est configuré
    ...(isFranceTravailConfigured() ? areas.filter(a => a.country === 'fr') : []).map(area => ({
      label: 'France Travail',
      run: () => fetchFranceTravailOffers(keywords, area.city),
    })),
    ...companies.map(c => ({
      label: `${c.name} (${c.ats})`,
      // Les pages carrières publient des postes dans le monde entier : on garde les pays voulus.
      // Les gros ATS (Workday, SmartRecruiters) sont interrogés avec les mots-clés du profil.
      run: async () => keepInCountries((await fetchCompanyJobs(c, { keywords, knownUrls: seen })) ?? [], countries),
    })),
  ];

  // Avec 100 entreprises, tout lancer d'un coup ouvrirait des centaines de connexions :
  // 6 sources à la fois, chacune isolée (une panne = un résultat "rejected", pas un crash).
  const results = await mapPool(tasks, 6, t =>
    t.run().then(
      (value): PromiseSettledResult<JobDetail[]> => ({ status: 'fulfilled', value }),
      (reason): PromiseSettledResult<JobDetail[]> => ({ status: 'rejected', reason }),
    ),
  );

  return results.flatMap((r, i) => {
    if (r.status === 'fulfilled') {
      console.log(`   · ${tasks[i].label} : ${r.value.length} offres`);
      return r.value;
    }
    console.warn(`   ⚠️ ${tasks[i].label} en échec : ${(r.reason as Error).message}`);
    return [];
  });
}

// Candidatures préparées par passage et par utilisateur : borne le coût (1 lettre = 1 appel Sonnet)
const PACKS_PER_RUN = 8;

/** Pipeline complet pour UN utilisateur. Lève une erreur en cas d'échec. */
async function processUser({ user, profile }: ActiveUser): Promise<Record<string, number>> {
  const mode = searchMode({ hasKey: !!user.anthropicKeyEncrypted, hasCv: !!profile.cvText, keywords: profile.keywords });
  if (!mode) throw new Error('Profil incomplet : aucun mot-clé et pas de clé Claude + CV');

  // Le client Claude n'existe qu'en mode noté : sans clé, aucun appel payant n'est possible
  const client = mode === 'scored' ? new Anthropic({ apiKey: decrypt(user.anthropicKeyEncrypted!) }) : null;
  const keywords = profile.keywords.length > 0 ? profile.keywords : await deriveKeywords(client!, profile.cvText!);
  // Profil créé avant les zones : on retombe sur l'ancien champ ville, en France
  const areas: SearchArea[] = profile.areas.length > 0 ? profile.areas : [{ country: 'fr', city: profile.location }];
  console.log(`   Mode : ${mode === 'scored' ? 'noté par Claude' : 'sans clé (non noté)'}`);
  // Logs PUBLICS si le dépôt est public (onglet Actions) : on n'y écrit que des compteurs,
  // jamais les mots-clés, villes ou e-mails, qui en diraient trop sur la recherche de quelqu'un.
  console.log(`   ${keywords.length} mots-clés · ${areas.length} zone(s) de recherche`);

  // Entonnoir : collecte → déduplication inter-sources → filtres gratuits → déjà vues → scoring payant
  const seen = await getSeenUrls(user.id);
  const fetched = await collect(user.id, keywords, areas, profile.useAdzuna, profile.useHimalayas, profile.contractTypes, seen);
  // Toutes les offres renvoyées sont « encore en ligne », y compris celles déjà vues (et les pages
  // de sites carrières non relues) : c'est ce qui permet de repérer celles qui ont disparu
  await touchOffers(fetched.map(o => o.url));
  const unique = dedupeAcrossSources(fetched.filter(o => !o.knownOnly));
  // Contrat hors critère : écarté sans être enregistré (gratuit, et l'offre redevient candidate
  // si l'utilisateur élargit ses critères). Contrat inconnu : gardé.
  const filtered = includeByTitle(excludeByTitle(unique, profile.excludeTerms), profile.includeTerms)
    .filter(o => contractWanted(classifyContract(o.employmentType, o.title), profile.contractTypes));
  const fresh = filtered.filter(o => !seen.has(normalizeUrl(o.url)));
  console.log(`   ${fetched.length} collectées → ${unique.length} uniques → ${filtered.length} après filtres → ${fresh.length} nouvelles`);

  // Plafond par exécution : le 1er passage sur 100 entreprises peut ramener des centaines
  // d'offres. Le reste sera noté aux exécutions suivantes (pas encore "vu", donc toujours frais).
  // Sans notation pour trier, le plafond est plus bas : le fil resterait lisible
  const { maxScoredPerRun, maxUnscoredPerRun } = await getSettings(); // réglables depuis /admin
  const batch = fresh.slice(0, mode === 'scored' ? maxScoredPerRun : maxUnscoredPerRun);
  if (fresh.length > batch.length) console.log(`   ⏳ ${fresh.length - batch.length} offres reportées à la prochaine exécution`);
  const offerIds = await upsertOffers(batch);
  // Filtre d'expérience AVANT Claude : inutile de payer la notation d'une offre « 8 ans+ »
  const maxYears = profile.maxExperienceYears;
  const tooSenior = new Set(batch.filter(o => tooMuchExperience(requiredYears(o.title, o.description, o.qualifications), maxYears)));
  const toScore = batch.filter(o => !tooSenior.has(o));
  if (tooSenior.size > 0) console.log(`   🎓 ${tooSenior.size} offres exigent plus de ${maxYears} ans d'expérience (non notées)`);
  // Mode sans clé : même suite du pipeline, avec une notation « vide » (scoring: null).
  // Une offre non notée n'est jamais écartée par le seuil (cf. insertUserOffers).
  let scoreFailed = 0;
  let scored;
  if (client) {
    const results = await scoreOffers(client, profile.cvText!, toScore);
    // Notation échouée (erreur ponctuelle, refus) : on N'ENREGISTRE PAS l'offre pour cet
    // utilisateur. Elle reste ainsi « nouvelle » et sera retentée à la prochaine exécution ;
    // l'enregistrer avec une note vide la marquerait « vue » pour toujours.
    const ok = results.filter(o => o.scoring !== null);
    scoreFailed = results.length - ok.length;
    if (scoreFailed > 0) console.log(`   🔁 ${scoreFailed} offres non notées (échec), retentées à la prochaine exécution`);
    scored = [...ok, ...[...tooSenior].map(o => ({ ...o, scoring: null }))];
  } else {
    scored = batch.map(o => ({ ...o, scoring: null }));
  }
  const inserted = await insertUserOffers(user.id, scored, offerIds, profile.rejectThreshold);
  // Puis on (re)classe tout le fil : expérience trop élevée, offres disparues des sources
  const feed = await reconcileFeed(user.id, maxYears, disabledSources(profile), profile.contractTypes);
  console.log(`   Fil : ${feed.experience} écartées (expérience), ${feed.contract} (contrat), ${feed.expired} probablement fermées, ${feed.restored} réintégrées`);
  const kept = inserted.kept - tooSenior.size;
  const rejected = inserted.rejected + tooSenior.size;

  // Préparation des candidatures (onglet « À envoyer ») : CV adapté + lettre pour les offres
  // au-dessus du seuil. Plafonnée par passage (une lettre = un appel Sonnet). Son échec ne doit
  // pas faire échouer la recherche, qui a déjà réussi.
  let packs = { prepared: 0, failed: 0, noCv: false };
  if (client) {
    try {
      packs = await preparePacks(user.id, client, PACKS_PER_RUN);
      if (packs.noCv) console.log('   📭 Candidatures non préparées : aucun CV dans la bibliothèque');
      else console.log(`   📨 ${packs.prepared} candidature(s) préparée(s)${packs.failed ? `, ${packs.failed} en échec` : ''}`);
    } catch (err) {
      console.warn(`   ⚠️ Préparation des candidatures en échec : ${(err as Error).message}`);
    }
  }

  return {
    fetched: fetched.length, unique: unique.length, afterFilters: filtered.length,
    new: batch.length, deferred: fresh.length - batch.length, kept, rejected,
    unscored: mode === 'unscored' ? 1 : 0,
    tooSenior: tooSenior.size, expired: feed.expired, scoreFailed,
    packsPrepared: packs.prepared, packsFailed: packs.failed,
  };
}

/**
 * Message d'erreur à montrer à l'utilisateur. Les erreurs Drizzle mettent la requête SQL et
 * TOUS ses paramètres (ici : des centaines de descriptions d'offres) dans .message ; la vraie
 * cause, l'erreur PostgreSQL, est dans .cause. On remonte la chaîne et on borne la longueur.
 */
function errorMessage(err: unknown): string {
  let e = err as { message?: string; cause?: unknown } | undefined;
  while (e?.cause && typeof e.cause === 'object') e = e.cause as typeof e;
  const message = e?.message ?? String(err);
  return message.length > 300 ? `${message.slice(0, 300)}…` : message;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Variable d'environnement facultative qui doit être un UUID (vide = absente). */
function optionalUuid(name: string): string | undefined {
  const value = process.env[name]?.trim();
  if (!value) return undefined;
  if (!UUID.test(value)) throw new Error(`${name} n'est pas un UUID valide`);
  return value;
}

async function main() {
  // Lancement manuel (bouton de l'interface) : un seul utilisateur, et la ligne "runs"
  // déjà créée par l'interface au moment du clic. Lancement planifié : tout le monde.
  const onlyUserId = optionalUuid('ONLY_USER_ID');
  const presetRunId = optionalUuid('RUN_ID');

  // Réanalyse (changement de CV de notation) : un seul utilisateur, aucune collecte
  if (process.env.MODE === 'rescore') {
    if (!onlyUserId || !presetRunId) throw new Error('MODE=rescore exige ONLY_USER_ID et RUN_ID');
    console.log(`▶ réanalyse, utilisateur ${onlyUserId.slice(0, 8)}`);
    const stats = await rescoreUser(onlyUserId); // une erreur est rattrapée plus bas (finishRun)
    await finishRun(presetRunId, { status: 'success', stats });
    console.log(`   ✅ ${stats.rescored} offres réanalysées (${stats.kept} retenues, ${stats.rejected} écartées)`);
    return;
  }

  const activeUsers = await getActiveUsers(onlyUserId);
  if (onlyUserId && activeUsers.length === 0) {
    const message = 'Profil incomplet : aucun mot-clé et pas de clé Claude + CV';
    // On clôt la ligne créée au clic, sinon l'interface afficherait « en cours » indéfiniment
    if (presetRunId) await finishRun(presetRunId, { status: 'error', error: message });
    throw new Error(`${message} (utilisateur ${onlyUserId})`);
  }
  console.log(`👥 ${activeUsers.length} utilisateur(s) actif(s)\n`);
  let failures = 0;

  for (const entry of activeUsers) {
    // Pseudonyme : 8 premiers caractères de l'UUID, assez pour retrouver la ligne en base
    // (côté admin), sans exposer l'identité de la personne dans des logs publics.
    console.log(`▶ utilisateur ${entry.user.id.slice(0, 8)}`);
    const runId = presetRunId ?? (await startRun(entry.user.id));
    try {
      const stats = await processUser(entry);
      await finishRun(runId, { status: 'success', stats });
      console.log(`   ✅ ${stats.kept} retenues, ${stats.rejected} écartées\n`);
    } catch (err) {
      failures++;
      const message = errorMessage(err);
      await finishRun(runId, { status: 'error', error: message });
      console.error(`   ❌ ${message}\n`);
    }
  }

  if (failures > 0) process.exitCode = 1;
}

main()
  .catch(async err => {
    console.error('ERREUR FATALE :', errorMessage(err));
    process.exitCode = 1;
    // Best effort : clore la ligne créée au clic. Échouera si c'est la base elle-même qui est
    // en cause ; l'interface s'en apercevra alors via l'API GitHub (src/lib/run-status.ts).
    const runId = process.env.RUN_ID?.trim();
    if (runId && UUID.test(runId)) {
      await finishRun(runId, { status: 'error', error: errorMessage(err) }).catch(() => {});
    }
  })
  .finally(() => pool.end());
