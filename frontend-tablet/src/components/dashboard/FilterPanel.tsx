import { useMemo } from 'react';
import { Monitor, Globe } from 'lucide-react';
import type { Document } from '../../types/index';

interface FilterPanelProps {
  /** Lista completa de documentos para calcular los chips dinámicos */
  documents: Document[];
  /** PC activo en el filtro, o null para "Vista Global" */
  activeFilter: string | null;
  /** Callback para cambiar el filtro activo */
  onFilterChange: (originPc: string | null) => void;
}

/**
 * FilterPanel — Barra horizontal superior con glassmorphism.
 *
 * Contiene:
 * - Botón "Vista Global" para limpiar filtros.
 * - Chips dinámicos generados a partir de los originPc únicos de los documentos.
 * - Contador de documentos por chip para máxima orientación al usuario.
 */
export function FilterPanel({ documents, activeFilter, onFilterChange }: FilterPanelProps) {
  // Calcular los originPc únicos y sus conteos de forma reactiva
  const pcStats = useMemo<Array<{ pc: string; count: number }>>(() => {
    const map = new Map<string, number>();
    for (const doc of documents) {
      map.set(doc.originPc, (map.get(doc.originPc) ?? 0) + 1);
    }
    return Array.from(map.entries())
      .map(([pc, count]) => ({ pc, count }))
      .sort((a, b) => b.count - a.count); // Más frecuentes primero
  }, [documents]);

  return (
    <nav
      id="filter-panel"
      aria-label="Filtros de origen de equipo"
      className={[
        // Glassmorphism base
        'relative z-10 flex items-center gap-2 px-4 py-3 overflow-x-auto',
        'border-b shrink-0',
        // Fondo Coinbase
        'bg-surface-card',
        'border-surface-border',
        // Ocultar scrollbar pero mantener scroll
        '[scrollbar-width:none] [&::-webkit-scrollbar]:hidden',
      ].join(' ')}
    >
      {/* ── Botón "Vista Global" ──────────────────────────────────── */}
      <button
        id="filter-global"
        onClick={() => onFilterChange(null)}
        aria-pressed={activeFilter === null}
        className={[
          'flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-semibold',
          'shrink-0 transition-all duration-200 select-none',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500',
          activeFilter === null
            ? [
                // Estado activo: estilo Coinbase (sólido primario sin sombras)
                'bg-brand-500',
                'text-white',
              ].join(' ')
            : [
                // Estado inactivo: estilo Coinbase
                'bg-transparent',
                'text-text-secondary',
                'border border-surface-border',
                'hover:bg-surface-bg',
              ].join(' '),
        ].join(' ')}
      >
        <Globe size={11} className="shrink-0" />
        Vista Global
        <span
          className={[
            'ml-0.5 px-1.5 py-0.5 rounded-full text-[10px] font-bold leading-none',
            activeFilter === null
              ? 'bg-white/25 text-white'
              : 'bg-surface-bg text-text-neutral',
          ].join(' ')}
        >
          {documents.length}
        </span>
      </button>

      {/* ── Separador vertical ───────────────────────────────────── */}
      {pcStats.length > 0 && (
        <div className="w-px h-5 bg-surface-border shrink-0" />
      )}

      {/* ── Chips dinámicos por originPc ─────────────────────────── */}
      {pcStats.map(({ pc, count }) => {
        const isActive = activeFilter === pc;
        return (
          <button
            key={pc}
            id={`filter-pc-${pc.replace(/[^a-zA-Z0-9]/g, '-')}`}
            onClick={() => onFilterChange(isActive ? null : pc)}
            aria-pressed={isActive}
            title={`Filtrar por ${pc}`}
            className={[
              'flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium',
              'shrink-0 transition-all duration-200 select-none whitespace-nowrap',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500',
              isActive
                ? [
                    // Estado activo: estilo Coinbase
                    'bg-brand-500',
                    'text-white',
                  ].join(' ')
                : [
                    // Estado inactivo: estilo Coinbase
                    'bg-transparent',
                    'text-text-secondary',
                    'border border-surface-border',
                    'hover:bg-surface-bg',
                  ].join(' '),
            ].join(' ')}
          >
            <Monitor
              size={10}
              className={isActive ? 'text-white/80' : 'text-text-neutral'}
            />
            <span className="max-w-[120px] truncate">{pc}</span>
            <span
              className={[
                'px-1.5 py-0.5 rounded-full text-[10px] font-bold leading-none',
                isActive
                  ? 'bg-white/25 text-white'
                  : 'bg-surface-bg text-text-neutral',
              ].join(' ')}
            >
              {count}
            </span>
          </button>
        );
      })}

      {/* Fade derecho para indicar scroll horizontal */}
      <div className="pointer-events-none absolute right-0 top-0 h-full w-8 bg-gradient-to-l from-surface-card" />
    </nav>
  );
}
