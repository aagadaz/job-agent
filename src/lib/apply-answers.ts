// Réponses types des formulaires de candidature. Module PUR : partagé par le Profil (saisie),
// l'onglet « À envoyer » (boutons « Copier ») et le serveur (validation par liste blanche).
// Ces réponses, c'est TOI qui les écris : l'agent ne répond jamais à ta place à une question
// sur ton salaire, ta disponibilité ou ton droit de travailler.

export const ANSWER_FIELDS = [
  { key: 'availability', label: 'Disponibilité', placeholder: 'Immédiate' },
  { key: 'salary', label: 'Prétentions salariales', placeholder: 'Ex. 45 – 50 k€ brut annuel' },
  { key: 'mobility', label: 'Mobilité / lieu', placeholder: 'Ex. Paris et Île-de-France, télétravail partiel' },
  { key: 'workAuthorization', label: 'Autorisation de travail', placeholder: 'Ex. Autorisé à travailler en France' },
  { key: 'linkedin', label: 'LinkedIn', placeholder: 'https://www.linkedin.com/in/…' },
  { key: 'github', label: 'GitHub / portfolio', placeholder: 'https://github.com/…' },
  { key: 'pitch', label: 'Présentation courte', placeholder: '2 ou 3 phrases pour le champ « Parlez-nous de vous »' },
] as const;

export type AnswerKey = (typeof ANSWER_FIELDS)[number]['key'];
export const MAX_ANSWER_CHARS = 600;
