import { Component, ErrorInfo, ReactNode } from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';

interface Props {
 children?: ReactNode;
}

interface State {
 hasError: boolean;
 error: Error | null;
}

export class GlobalErrorBoundary extends Component<Props, State> {
 public state: State = {
 hasError: false,
 error: null
 };

 public static getDerivedStateFromError(error: Error): State {
 // Update state so the next render will show the fallback UI.
 return { hasError: true, error };
 }

 public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
 console.error('[GlobalErrorBoundary] Uncaught error:', error, errorInfo);
 
 // Auto-reinicio después de 3 segundos
 setTimeout(() => {
 window.location.reload();
 }, 3000);
 }

 public render() {
 if (this.state.hasError) {
 return (
 <div className="fixed inset-0 bg-red-50 dark:bg-red-900 flex flex-col items-center justify-center p-8 text-center animate-[fadeIn_0.3s_ease-out]">
 <div className="w-24 h-24 bg-red-100 dark:bg-red-800 rounded-full flex items-center justify-center mb-6 animate-pulse">
 <AlertTriangle className="w-12 h-12 text-red-600 dark:text-red-300"/>
 </div>
 
 <h1 className="text-3xl font-bold text-red-900 dark:text-white mb-4">
 Se ha producido un error inesperado
 </h1>
 
 <p className="text-red-700 dark:text-red-200 mb-8 max-w-lg text-lg">
 La aplicación ha encontrado un fallo interno crítico. 
 El sistema se está recuperando automáticamente...
 </p>
 
 <div className="flex items-center gap-3 px-6 py-3 bg-white/50 dark:bg-black/20 rounded-full text-red-800 dark:text-red-200 font-medium border border-red-200 dark:border-red-800">
 <RefreshCw className="w-5 h-5 animate-spin"/>
 Reiniciando interfaz...
 </div>
 </div>
 );
 }

 return this.props.children;
 }
}
