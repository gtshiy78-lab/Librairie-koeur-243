import { Component, type ErrorInfo, type ReactNode } from 'react';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends Component<Props, State> {
  public state: State = {
    hasError: false,
    message: '',
  };

  public static getDerivedStateFromError(error: Error): State {
    return {
      hasError: true,
      message: error.message || 'Une erreur inattendue est survenue.',
    };
  }

  public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error('ErrorBoundary caught:', error, errorInfo);
  }

  public render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-paper flex items-center justify-center p-4 sm:p-6">
          <div className="max-w-md w-full rounded-2xl border border-line bg-surface p-6 sm:p-8 text-center">
            <h1 className="font-editorial text-2xl sm:text-3xl font-semibold text-ink">
              Interruption momentanée
            </h1>
            <p className="mt-3 text-sm text-ink-muted leading-relaxed">
              Librairie Kœur a rencontré une erreur d’affichage. Vos données enregistrées sont
              conservées.
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="mt-6 w-full sm:w-auto cursor-pointer rounded-sm bg-cobalt px-5 py-3 text-sm font-medium text-white hover:bg-cobalt-hover transition-colors min-h-[44px]"
            >
              Recharger l’application
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
