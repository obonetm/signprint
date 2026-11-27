import { lazy, type ComponentType } from 'react';
import { WifiOff } from 'lucide-react';

/**
 * Carga diferida de las pantallas de administración (AUDITORIA fase 10c): no forman parte del arranque de la tablet.
 *
 * El service worker solo guarda lo que ya se descargó alguna vez. Por eso el editor de firma (que tiene que funcionar
 * sin conexión) NO se carga así, y si una de estas pantallas no se puede descargar se muestra un aviso en lugar de
 * romper la aplicación: de todos modos necesitan red para hablar con el servidor.
 */
function OfflineView() {
  return (
    <div role="alert" className="h-full flex flex-col items-center justify-center gap-3 p-8 text-center text-text-secondary">
      <WifiOff size={32} />
      <p className="text-sm">Esta pantalla necesita conexión con el servidor. Compruebe la red y vuelva a intentarlo.</p>
    </div>
  );
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- las props las comprueba el componente cargado
export function lazyView<P extends Record<string, any>>(load: () => Promise<ComponentType<P>>) {
  return lazy(() => load().then(
    (Component) => ({ default: Component }),
    (err: unknown) => {
      console.error('[lazyView] No se pudo cargar la pantalla:', err);
      return { default: OfflineView as unknown as ComponentType<P> };
    },
  ));
}

/** Mientras se descarga la pantalla. */
export function ViewLoading() {
  return (
    <div className="h-full flex items-center justify-center">
      <div className="animate-spin rounded-full h-10 w-10 border-b-4 border-brand-500" aria-label="Cargando" />
    </div>
  );
}
