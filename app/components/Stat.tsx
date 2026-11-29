/** Briques d'affichage du tableau de bord. Aucune logique métier ici : ces composants
 *  reçoivent des nombres déjà calculés et se contentent de les mettre en forme. */

export function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="rounded-lg border p-4">
      <h2 className="mb-3 text-sm font-medium text-gray-500">{title}</h2>
      {children}
    </section>
  );
}

export function Stat({ label, value, tone = 'neutral' }: { label: string; value: string; tone?: 'neutral' | 'good' | 'bad' }) {
  const color = tone === 'bad' ? 'text-red-600' : tone === 'good' ? 'text-emerald-600' : 'text-gray-900';
  return (
    <div>
      <div className={`text-2xl font-semibold tabular-nums ${color}`}>{value}</div>
      <div className="text-sm text-gray-500">{label}</div>
    </div>
  );
}

/** Une étape d'entonnoir : barre proportionnelle à la plus grande valeur. */
export function FunnelRow({ label, value, max }: { label: string; value: number; max: number }) {
  const pct = max > 0 ? Math.max(1, Math.round((value / max) * 100)) : 0;
  return (
    <div className="flex items-center gap-3 text-sm">
      <span className="w-32 shrink-0 text-gray-500">{label}</span>
      <div className="h-2 flex-1 overflow-hidden rounded bg-gray-100">
        <div className="h-full rounded bg-gray-900" style={{ width: `${pct}%` }} />
      </div>
      <span className="w-16 shrink-0 text-right tabular-nums">{value.toLocaleString('fr-FR')}</span>
    </div>
  );
}

export interface BarPoint { label: string; value: number; failed?: boolean }

/** Histogramme minimal. Hauteurs en pourcentage : le conteneur fixe la hauteur réelle,
 *  donc le graphique s'adapte à la largeur de l'écran sans calcul de pixels. */
export function BarChart({ points, emptyLabel = 'Aucune donnée' }: { points: BarPoint[]; emptyLabel?: string }) {
  if (points.length === 0) return <p className="text-sm text-gray-500">{emptyLabel}</p>;
  const max = Math.max(...points.map(p => p.value), 1);

  return (
    <div className="flex h-32 items-end gap-1" role="img" aria-label={`Histogramme de ${points.length} valeurs`}>
      {points.map((p, i) => (
        <div key={i} className="flex flex-1 flex-col items-center gap-1">
          <div
            className={`w-full rounded-t ${p.failed ? 'bg-red-500' : 'bg-gray-900'}`}
            style={{ height: `${Math.max(2, (p.value / max) * 100)}%` }}
            title={`${p.label} : ${p.value}${p.failed ? ' (échec)' : ''}`}
          />
          <span className="truncate text-[10px] text-gray-400">{p.label}</span>
        </div>
      ))}
    </div>
  );
}