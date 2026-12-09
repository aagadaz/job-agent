import type Anthropic from '@anthropic-ai/sdk';
import { isPermutation, type Bullet, type BulletRewrite, type CvStructure, type SkillLine, type Tailoring } from './docx-cv';
import { fold } from './text';

// Préparation d'une candidature : choisir la langue, le CV, et l'adapter à l'offre.
// Module sans base de données : testable avec des données fabriquées.

export type Lang = 'fr' | 'en';

// Mots outils très fréquents, propres à chaque langue : compter leurs occurrences suffit à
// reconnaître la langue d'une annonce (méthode des « stop words », robuste sur quelques lignes).
const STOP: Record<Lang, Set<string>> = {
  fr: new Set(['le', 'la', 'les', 'des', 'du', 'et', 'est', 'une', 'pour', 'dans', 'avec', 'vous', 'nous', 'sur', 'au', 'aux', 'sont', 'votre', 'notre', 'qui', 'que', 'par', 'en']),
  en: new Set(['the', 'and', 'of', 'to', 'is', 'are', 'for', 'with', 'you', 'we', 'our', 'your', 'on', 'in', 'will', 'as', 'be', 'this', 'that', 'an', 'or']),
};

/** Langue d'une offre (titre + description). Égalité ou texte vide → français. */
export function detectLanguage(text: string): Lang {
  const words = fold(text).toLowerCase().match(/[a-z]+/g) ?? [];
  let fr = 0;
  let en = 0;
  for (const w of words.slice(0, 1500)) {
    if (STOP.fr.has(w)) fr++;
    if (STOP.en.has(w)) en++;
  }
  return en > fr * 1.2 ? 'en' : 'fr';
}

export interface CvChoice { id: string; lang: string | null; active: boolean; text?: string }

/**
 * Langue d'un CV : celle choisie dans le Profil si elle l'est, sinon DÉDUITE de son texte.
 * Sans cette déduction, deux CV ajoutés sans préciser la langue tombaient sur le repli
 * « CV de notation » (souvent le français) même pour une offre en anglais.
 */
export const cvLanguage = (cv: CvChoice): Lang | null =>
  cv.lang === 'fr' || cv.lang === 'en' ? cv.lang : cv.text ? detectLanguage(cv.text) : null;

/**
 * CV de la langue de l'offre. Priorité : langue choisie dans le Profil, puis langue déduite du
 * texte ; à égalité, le CV de notation passe devant. À défaut, le CV de notation, puis le premier.
 */
export function pickCv<T extends CvChoice>(cvs: readonly T[], lang: Lang): T | null {
  const rank = (c: T) => (c.lang === lang ? 0 : cvLanguage(c) === lang ? 1 : 2) * 2 + (c.active ? 0 : 1);
  const best = [...cvs].sort((a, b) => rank(a) - rank(b))[0];
  if (best && cvLanguage(best) === lang) return best;
  return cvs.find(c => c.active) ?? cvs[0] ?? null;
}

// Titres proposables sous le nom. Le choix reste dans cette liste (plus le titre d'origine) :
// on oriente la lecture du recruteur sans inventer un métier que le CV ne montre pas.
export const TITLE_OPTIONS: Record<Lang, string[]> = {
  fr: ['Data Scientist', 'Machine Learning Engineer', 'Ingénieur IA', 'Data Scientist / ML Engineer', 'Ingénieur Data & IA'],
  en: ['Data Scientist', 'Machine Learning Engineer', 'AI Engineer', 'Data Scientist / ML Engineer', 'Data & AI Engineer'],
};

/**
 * Titre déduit SANS Claude de l'intitulé de l'offre : « Remote Machine Learning Engineer »,
 * « ML Engineer (H/F) », « Ingénieur Machine Learning » → « Machine Learning Engineer ».
 * Déterministe et gratuit : le modèle n'est consulté que si aucune règle ne s'applique.
 * Un intitulé qui combine data science et ML donne le titre combiné.
 */
const TITLE_RULES: { re: RegExp; title: Record<Lang, string> }[] = [
  { re: /\b(machine learning|ml) (engineer|ingenieur)|ingenieur (en )?(machine learning|ml)\b|\bmle\b|\bmlops\b/, title: { fr: 'Machine Learning Engineer', en: 'Machine Learning Engineer' } },
  { re: /\bdata scien(tist|ce)\b|\bscientifique des donnees\b/, title: { fr: 'Data Scientist', en: 'Data Scientist' } },
  { re: /\b(ai|ia|genai|llm|nlp) (engineer|ingenieur)|ingenieur (ia|genai|nlp|intelligence artificielle)\b|\bapplied scientist\b/, title: { fr: 'Ingénieur IA', en: 'AI Engineer' } },
];

export function titleFromOfferTitle(offerTitle: string, lang: Lang): string | null {
  const t = fold(offerTitle).replace(/[^a-z0-9]+/g, ' ').trim();
  const hits = TITLE_RULES.filter(r => r.re.test(t)).map(r => r.title[lang]);
  if (hits.includes('Data Scientist') && hits.includes('Machine Learning Engineer')) return 'Data Scientist / ML Engineer';
  return hits[0] ?? null;
}

const MODEL = process.env.CLAUDE_MODEL || 'claude-haiku-5-5';
const MAX_OFFER_CHARS = 5_000;

const toolFor = (titles: string[]): Anthropic.Tool => ({
  name: 'tailor_cv',
  description: 'Enregistre le titre choisi et l’ordre des compétences adaptés à l’offre',
  input_schema: {
    type: 'object',
    properties: {
      // enum : le schéma lui-même interdit un titre hors liste (« Remote ML Engineer »…)
      title: { type: 'string', enum: titles, description: 'Un titre de la liste fournie' },
      skills: {
        type: 'array',
        description: 'Chaque ligne de compétences, avec ses éléments RÉORDONNÉS (les plus pertinents pour l’offre d’abord)',
        items: {
          type: 'object',
          properties: {
            label: { type: 'string' },
            items: { type: 'array', items: { type: 'string' } },
          },
          required: ['label', 'items'],
        },
      },
    },
    required: ['title', 'skills'],
  },
});

const SYSTEM = `Tu adaptes un CV à une offre d'emploi SANS RIEN INVENTER.
Tu as deux leviers, et seulement deux :
1. Le titre sous le nom : choisis dans la liste fournie celui qui correspond le mieux à l'intitulé de l'offre, recopié exactement. Si aucun ne colle mieux que le titre actuel, garde le titre actuel.
2. L'ordre des éléments de chaque ligne de compétences : mets d'abord ceux que l'offre demande ou qui en sont les plus proches. Recopie chaque élément EXACTEMENT, sans en ajouter, en retirer ni en reformuler un seul.
Ne modifie pas les libellés des lignes.`;

/** Ce que Claude renvoie, nettoyé : titre dans la liste autorisée, lignes = permutations exactes. */
export function validateTailoring(raw: unknown, cv: CvStructure, lang: Lang): Tailoring {
  const r = (raw ?? {}) as { title?: unknown; skills?: unknown };
  const allowed = [cv.title, ...TITLE_OPTIONS[lang]].filter((t): t is string => !!t);
  const title = typeof r.title === 'string' ? allowed.find(t => fold(t) === fold(r.title as string)) ?? null : null;
  const proposed = Array.isArray(r.skills) ? (r.skills as { label?: unknown; items?: unknown }[]) : [];
  const skills: SkillLine[] = cv.skills.map(line => {
    const p = proposed.find(x => typeof x.label === 'string' && fold(x.label).trim() === fold(line.label).trim());
    const items = Array.isArray(p?.items) ? (p.items as unknown[]).filter((x): x is string => typeof x === 'string') : [];
    // Remettre les libellés EXACTS de l'original (Claude a pu changer une casse) dans le nouvel ordre
    const ordered = items.map(i => line.items.find(o => fold(o).trim() === fold(i).trim())).filter((x): x is string => !!x);
    return { label: line.label, items: isPermutation(line.items, ordered) ? ordered : line.items };
  });
  return { title: title && title !== cv.title ? title : null, skills };
}

export interface OfferForPack { title: string; company: string; description: string; qualifications: string }

/** Demande l'adaptation à Claude (modèle rapide), puis la valide. */
export async function tailorCv(client: Anthropic, cv: CvStructure, offer: OfferForPack, lang: Lang): Promise<Tailoring> {
  if (cv.skills.length === 0 && !cv.title) return { title: null, skills: [] };
  const lines = cv.skills.map(s => `- ${s.label} : ${s.items.join(' | ')}`).join('\n');
  const allowed = [...new Set([cv.title, ...TITLE_OPTIONS[lang]].filter((t): t is string => !!t))];
  const tool = toolFor(allowed);
  const offerText = `${offer.title} — ${offer.company}\n${offer.description}\n${offer.qualifications}`.slice(0, MAX_OFFER_CHARS);
  const message = await client.messages.create({
    model: MODEL,
    max_tokens: 1500,
    system: SYSTEM,
    tools: [tool],
    tool_choice: { type: 'tool', name: tool.name },
    messages: [{
      role: 'user',
      content: `<titre_actuel>${cv.title ?? ''}</titre_actuel>\n<titres_possibles>\n${TITLE_OPTIONS[lang].join('\n')}\n</titres_possibles>\n<competences>\n${lines}\n</competences>\n\n<offre>\n${offerText}\n</offre>`,
    }],
  });
  const toolUse = message.content.find(b => b.type === 'tool_use');
  const tailoring = validateTailoring(toolUse?.input, cv, lang);
  // La règle sur l'intitulé l'emporte : c'est le mot que le recruteur a écrit lui-même
  const fromTitle = titleFromOfferTitle(offer.title, lang);
  if (fromTitle) tailoring.title = fromTitle !== cv.title ? fromTitle : null;
  return tailoring;
}

/** Résumé lisible des changements, pour la carte « Prête à envoyer ». */
export function describeTailoring(t: Tailoring | null, cv: CvStructure | null): string[] {
  if (!t || !cv) return [];
  const out: string[] = [];
  if (t.title) out.push(`Titre : « ${t.title} »`);
  for (const line of t.skills) {
    const before = cv.skills.find(s => s.label === line.label);
    if (before && before.items.join() !== line.items.join()) out.push(`${line.label} : ${line.items.slice(0, 3).join(', ')}… en tête`);
  }
  return out;
}

// ─── Reformulation des puces avec le vocabulaire de l'offre ───
//
// Claude reformule ; le CODE vérifie chaque puce avant de l'accepter :
//   1. mêmes chiffres (0,83 · 3 sur 4 · 37 000 · +900…), ni ajoutés ni perdus ;
//   2. longueur proche (le CV doit tenir sur une page) ;
//   3. aucun terme technique NOUVEAU (sigle, outil, nom propre) qui ne soit ni dans le CV ni
//      dans l'offre : ce serait inventé. Un terme repris de l'offre est accepté mais SIGNALÉ,
//      pour que tu le relises (« MLOps » pour un modèle réentraîné chaque nuit, par exemple).
// Une puce qui échoue à un contrôle reste telle quelle : jamais de demi-mesure.

const REWRITE_MODEL = process.env.CLAUDE_REWRITE_MODEL || MODEL;
const MAX_BULLET_GROWTH = 1.12;

/** Nombres d'un texte, normalisés (« 37 000 » = 37000, « 0,83 » = 0.83), triés. */
export function numbersOf(text: string): string[] {
  const joined = text.replace(/(\d)[\s\u00a0\u202f](?=\d{3}\b)/g, '$1');
  return (joined.match(/\d+(?:[.,]\d+)?/g) ?? []).map(n => n.replace(',', '.')).sort();
}

/**
 * Termes « techniques » d'un texte : sigles et mots à plusieurs majuscules (AUC, MLOps, XGBoost),
 * mots avec chiffre ou ponctuation interne (Next.js, S3, C++), noms propres en milieu de phrase.
 */
export function technicalTerms(text: string): string[] {
  const out: string[] = [];
  const re = /[\p{L}\p{N}][\p{L}\p{N}+#./&-]*[\p{L}\p{N}+#]|[\p{L}\p{N}]/gu;
  for (const m of text.matchAll(re)) {
    const tok = m[0];
    const before = text.slice(0, m.index).trimEnd();
    const sentenceStart = before === '' || /[.:;!?(«"]$/.test(before);
    const upper = (tok.match(/\p{Lu}/gu) ?? []).length;
    const technical = upper >= 2
      || (/\p{N}/u.test(tok) && /\p{L}/u.test(tok))
      || /\p{L}[.+#]\p{L}?/u.test(tok)
      || (upper === 1 && /^\p{Lu}/u.test(tok) && !sentenceStart);
    if (technical) out.push(tok);
  }
  return out;
}

const key = (s: string) => fold(s).replace(/[^a-z0-9+#]/g, '');

/**
 * Termes de l'offre qu'on accepte de reprendre même s'ils ne sont pas dans le CV : des mots de
 * MÉTIER qui décrivent une pratique (MLOps pour un modèle réentraîné automatiquement, KPI pour
 * des indicateurs…). Un OUTIL ou une techno (Kubernetes, Databricks, AWS) absent du CV est
 * toujours refusé : l'avoir dans l'offre ne prouve pas que tu l'as utilisé.
 */
const PRACTICE_TERMS = new Set([
  'mlops', 'devops', 'dataops', 'cicd', 'ci', 'cd', 'etl', 'elt', 'api', 'apis', 'rest', 'kpi', 'kpis', 'bi', 'saas', 'b2b', 'b2c',
  'poc', 'mvp', 'roi', 'ab', 'nlp', 'llm', 'llms', 'ml', 'ia', 'ai', 'genai', 'rag', 'cv', 'ux', 'ui', 'sql', 'nosql', 'agile', 'scrum',
  'endtoend', 'timeseries', 'forecasting', 'feature', 'features', 'dashboard', 'dashboards', 'pipeline', 'pipelines',
]);

export type RewriteCheck = { ok: true; fromOffer: string[] } | { ok: false; reason: string };

/** Contrôles d'une reformulation (voir l'en-tête de section). Pur, donc testable. */
export function checkRewrite(original: string, text: string, cvText: string, offerText: string): RewriteCheck {
  const t = text.replace(/\s+/g, ' ').trim();
  if (!t) return { ok: false, reason: 'vide' };
  if (t.length > original.length * MAX_BULLET_GROWTH + 15) return { ok: false, reason: 'trop longue' };
  if (t.length < original.length * 0.6) return { ok: false, reason: 'trop courte (information perdue)' };
  if (numbersOf(original).join('|') !== numbersOf(t).join('|')) return { ok: false, reason: 'chiffres modifiés' };
  const known = key(`${cvText} ${original}`);
  const offer = key(offerText);
  const fromOffer: string[] = [];
  for (const term of technicalTerms(t)) {
    const k = key(term);
    if (!k || known.includes(k)) continue;
    if (offer.includes(k) && PRACTICE_TERMS.has(k)) { if (!fromOffer.includes(term)) fromOffer.push(term); continue; }
    return { ok: false, reason: `terme absent de ton CV : ${term}` };
  }
  return { ok: true, fromOffer };
}

const REWRITE_TOOL: Anthropic.Tool = {
  name: 'rewrite_bullets',
  description: 'Enregistre les puces reformulées (uniquement celles qui changent)',
  input_schema: {
    type: 'object',
    properties: {
      bullets: {
        type: 'array',
        items: {
          type: 'object',
          properties: { id: { type: 'integer' }, text: { type: 'string', description: 'Nouveau texte de la puce, SANS le libellé en gras' } },
          required: ['id', 'text'],
        },
      },
    },
    required: ['bullets'],
  },
};

const REWRITE_SYSTEM = `Tu reformules des puces de CV pour qu'elles parlent le langage d'une offre d'emploi, SANS RIEN INVENTER.
Règles strictes :
- Chaque fait, chiffre, technologie et résultat de la puce est conservé. Aucun chiffre ajouté, retiré ou arrondi.
- N'ajoute aucune compétence, aucun outil, aucune responsabilité, aucun résultat que la puce ne décrit pas déjà.
- Reprends un terme de l'offre UNIQUEMENT s'il désigne exactement ce que la puce décrit (synonyme ou terme du métier) : « mis à jour automatiquement chaque nuit » peut devenir « réentraîné chaque nuit (MLOps) » ; un outil que la puce ne cite pas ne doit jamais apparaître.
- Même langue que la puce. Longueur comparable (au plus 10 % de plus) : le CV doit rester sur une page.
- Ne reformule que les puces où c'est utile pour cette offre ; renvoie seulement celles-là.
- Le libellé en gras (avant les deux-points) n'est pas à réécrire : renvoie seulement le texte qui le suit.`;

/** Puces à proposer : expériences et projets, hors lignes « Stack : … » (listes, pas des phrases). */
export const rewritable = (b: Bullet) => b.body.length >= 40 && !/^stack\b/i.test(`${b.label} ${b.body}`.trim());

export async function rewriteBullets(
  client: Anthropic, bullets: Bullet[], offer: OfferForPack, cvText: string,
): Promise<BulletRewrite[]> {
  const candidates = bullets.filter(rewritable);
  if (candidates.length === 0) return [];
  const offerText = `${offer.title} — ${offer.company}\n${offer.description}\n${offer.qualifications}`.slice(0, MAX_OFFER_CHARS);
  const list = candidates.map(b => `[${b.id}] ${b.label ? `(libellé : ${b.label}) ` : ''}${b.body}`).join('\n');
  const message = await client.messages.create({
    model: REWRITE_MODEL,
    max_tokens: 4000,
    system: REWRITE_SYSTEM,
    tools: [REWRITE_TOOL],
    tool_choice: { type: 'tool', name: REWRITE_TOOL.name },
    messages: [{ role: 'user', content: `<puces>\n${list}\n</puces>\n\n<offre>\n${offerText}\n</offre>` }],
  });
  const toolUse = message.content.find(b => b.type === 'tool_use');
  const raw = (toolUse?.input as { bullets?: { id?: unknown; text?: unknown }[] } | undefined)?.bullets ?? [];
  const out: BulletRewrite[] = [];
  for (const r of raw) {
    const b = candidates.find(c => c.id === r.id);
    if (!b || typeof r.text !== 'string' || out.some(o => o.id === b.id)) continue;
    const text = r.text.replace(/\s+/g, ' ').trim();
    if (fold(text) === fold(b.body)) continue;
    const check = checkRewrite(b.body, text, cvText, offerText);
    if (check.ok) out.push({ id: b.id, original: b.body, text, fromOffer: check.fromOffer });
    // Refus silencieux : les journaux du worker sont publics, on n'y écrit pas de texte de CV
  }
  return out;
}
