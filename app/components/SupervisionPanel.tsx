import { recentRuns, runHealth, scoringHealth, offersBySource, recentErrors } from '@/db/monitoring';
import { BarChart, Card, FunnelRow, Stat, type BarPoint } from './Stat';

/**
 * Supervision du pipeline pour UN utilisateur : santé des recherches, entonnoir du dernier
 * run, historique, sources et erreurs. Rendu dans la page d'administration.
 *
 * Composant serveur : il fait ses propres requêtes. La page hôte doit donc porter
 * `export const dynamic = 'force-dynamic'`, sinon elle afficherait un état mis en cache —
 * exactement ce qu'une page de supervision ne doit pas faire.
 */

function depuis(date: Date | null): string {
  if (!date) return 'jamais';
  const h = Math.floor((Date.now() - date.getTime()) / 3_600_000);
  if (h < 1) return "il y a moins d'une heure";
  if (h < 24) return `il y a ${h} h`;
  const j = Math.floor(h / 24);
  return `il y a ${j} jour${j > 1 ? 's' : ''}`;
}

export async function SupervisionPanel({ userId }: { userId: string }) {
  const [runs, health, scoring, sources, errors] = await Promise.all([
    recentRuns(userId),
    runHealth(userId),
    scoringHealth(userId),
    offersBySource(userId),
    recentErrors(userId),
  ]);

  const dernier = runs[runs.length - 1];
  const s = dernier?.stats ?? {};
  const maxEntonnoir = s.fetched ?? 0;

  // Un run qui n'a pas tourné depuis plus de 48 h est suspect : la recherche est quotidienne.
  // 48 h plutôt que 24 h pour absorber un week-end ou un retard de GitHub Actions.
  const enRetard = !health.lastSuccess || Date.now() - new Date(health.lastSuccess).getTime() > 48 * 3_600_000;
  const pctEchec = health.total > 0 ? Math.round((health.failed / health.total) * 100) : 0;
  const pctNonNote = scoring.total > 0 ? Math.round((scoring.unscored / scoring.total) * 1000) / 10 : 0;

  const barres: BarPoint[] = runs.map(r => ({
    label: new Date(r.startedAt).toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' }),
    value: r.stats?.new ?? 0,
    failed: r.status === 'error',
  }));

  return (
    <section className="rounded-xl border bg-white p-4 sm:p-6">
      <h2 className="mb-4 text-lg font-semibold">Administration · Supervision</h2>

      <div className="space-y-4">
        <Card title="État">
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            <Stat
              label="Dernière recherche réussie"
              value={depuis(health.lastSuccess ? new Date(health.lastSuccess) : null)}
              tone={enRetard ? 'bad' : 'good'}
            />
            <Stat label="Runs sur 30 jours" value={String(health.total)} />
            <Stat label="Échecs sur 30 jours" value={`${health.failed} (${pctEchec} %)`} tone={health.failed > 0 ? 'bad' : 'good'} />
            <Stat label="Offres sans note" value={`${pctNonNote} %`} tone={pctNonNote > 10 ? 'bad' : 'neutral'} />
          </div>
        </Card>

        <Card title="Dernière recherche">
          {dernier ? (
            <div className="space-y-2">
              <FunnelRow label="Récupérées" value={s.fetched ?? 0} max={maxEntonnoir} />
              <FunnelRow label="Après filtres" value={s.afterFilters ?? 0} max={maxEntonnoir} />
              {/* « Jamais vues » et non « Nouvelles » : la chute vient de la déduplication,
                  pas d'un filtre. Le libellé évite de relire ce creux comme une restriction. */}
              <FunnelRow label="Jamais vues" value={s.new ?? 0} max={maxEntonnoir} />
              <FunnelRow label="Gardées" value={s.kept ?? 0} max={maxEntonnoir} />
              <p className="pt-1 text-xs text-gray-500">
                {new Date(dernier.startedAt).toLocaleString('fr-FR')} · {dernier.seconds ?? '?'} s · {dernier.status}
              </p>
            </div>
          ) : (
            <p className="text-sm text-gray-500">Aucune recherche enregistrée.</p>
          )}
        </Card>

        <Card title="Offres jamais vues par recherche (14 dernières)">
          <BarChart points={barres} emptyLabel="Aucune recherche sur la période." />
        </Card>

        <Card title="Sources sur 30 jours">
          {sources.length ? (
            <div className="space-y-2">
              {sources.map(src => (
                <FunnelRow key={src.source} label={src.source} value={src.n} max={sources[0].n} />
              ))}
            </div>
          ) : (
            <p className="text-sm text-gray-500">Aucune offre récupérée sur 30 jours.</p>
          )}
        </Card>

        {errors.length > 0 && (
          <Card title="Dernières erreurs">
            <ul className="space-y-2 text-sm">
              {errors.map(e => (
                <li key={e.id} className="flex flex-col gap-0.5 border-l-2 border-red-300 pl-3">
                  <span className="text-xs text-gray-500">{new Date(e.startedAt).toLocaleString('fr-FR')}</span>
                  <span className="text-gray-900">{e.error}</span>
                </li>
              ))}
            </ul>
          </Card>
        )}
      </div>
    </section>
  );
}
