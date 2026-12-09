import type { PreviewBlock, PreviewPara } from '@/lib/docx-cv';

// Aperçu d'un CV Word dans la page (composant serveur, sans JavaScript côté navigateur).
// La « feuille » garde des couleurs de papier (blanc, encre noire) même en mode sombre :
// c'est un aperçu du document tel que le recruteur le verra.

function Para({ p, highlight }: { p: PreviewPara; highlight: boolean }) {
  const text = p.runs.map(r => r.text).join('');
  if (!text.trim()) return <div className="h-1.5" aria-hidden />;
  const content = p.runs.map((r, i) => {
    const cls = `${r.bold ? 'font-bold' : ''} ${r.italic ? 'italic' : ''}`;
    return r.href
      ? <a key={i} href={r.href} target="_blank" rel="noopener noreferrer" className={`${cls} text-[#1d4ed8] underline`}>{r.text}</a>
      : <span key={i} className={cls}>{r.text}</span>;
  });
  const mark = highlight && p.changed
    ? { backgroundColor: '#fef3c7', boxShadow: 'inset 3px 0 0 #f59e0b', borderRadius: 2 }
    : undefined;
  const align = p.align === 'right' ? 'text-right' : p.align === 'center' ? 'text-center' : 'text-left';
  if (p.heading) {
    return <p className={`mt-3 border-b pb-0.5 font-bold tracking-wide ${align}`} style={{ borderColor: '#d1d5db', ...mark }}>{content}</p>;
  }
  if (p.bullet) {
    return (
      <p className="relative pl-5" style={mark} title={highlight && p.changed ? 'Adapté pour cette offre' : undefined}>
        <span className="absolute left-1.5" aria-hidden>•</span>{content}
      </p>
    );
  }
  return <p className={align} style={mark} title={highlight && p.changed ? 'Adapté pour cette offre' : undefined}>{content}</p>;
}

export function CvPreview({ blocks, highlight = false }: { blocks: PreviewBlock[]; highlight?: boolean }) {
  return (
    <article
      className="mx-auto w-full max-w-[820px] overflow-x-auto rounded-md border p-5 text-[12.5px] leading-snug shadow-sm sm:p-10"
      style={{ backgroundColor: '#ffffff', color: '#111827', fontFamily: 'Verdana, ui-sans-serif, system-ui, sans-serif' }}
      aria-label="Aperçu du CV"
    >
      {blocks.map((b, i) =>
        b.kind === 'p' ? <Para key={i} p={b.p} highlight={highlight} /> : (
          <table key={i} className="w-full table-fixed border-collapse">
            {b.cols.length > 0 && <colgroup>{b.cols.map((w, c) => <col key={c} style={{ width: `${w}%` }} />)}</colgroup>}
            <tbody>
              {b.rows.map((cells, r) => (
                <tr key={r} className="align-top">
                  {cells.map((cell, c) => (
                    <td key={c} colSpan={cell.span} className="px-0 py-0 pr-2 last:pr-0">
                      {cell.paras.map((p, k) => <Para key={k} p={p} highlight={highlight} />)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        ),
      )}
    </article>
  );
}
