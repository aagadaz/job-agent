'use client';

import { useState } from 'react';

/** Copie un texte dans le presse-papiers ; « Copié ✓ » pendant 1,5 s. */
export function CopyButton({ text, label = 'Copier', className = '' }: { text: string; label?: string; className?: string }) {
  const [done, setDone] = useState<'ok' | 'fail' | null>(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setDone('ok');
    } catch {
      setDone('fail'); // navigateur qui refuse (page non sécurisée, permission) : on le dit
    }
    setTimeout(() => setDone(null), 1500);
  };
  return (
    <button type="button" onClick={copy} className={`rounded-md border px-2 py-1 text-xs font-medium text-gray-700 hover:bg-gray-100 ${className}`}>
      {done === 'ok' ? 'Copié ✓' : done === 'fail' ? 'Copie impossible' : label}
    </button>
  );
}
