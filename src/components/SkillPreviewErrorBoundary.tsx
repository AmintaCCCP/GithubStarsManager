import React from 'react';
import { AlertTriangle, RotateCcw, X } from 'lucide-react';
import { Button } from './ui/button';
import { useT } from '../i18n/useT';

interface SkillPreviewErrorBoundaryInnerProps {
  children: React.ReactNode;
  resetKey?: string | null;
  onClose?: () => void;
  title: string;
  description: string;
  retryLabel: string;
  closeLabel: string;
}

interface SkillPreviewErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

class SkillPreviewErrorBoundaryInner extends React.Component<
  SkillPreviewErrorBoundaryInnerProps,
  SkillPreviewErrorBoundaryState
> {
  constructor(props: SkillPreviewErrorBoundaryInnerProps) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error: unknown): SkillPreviewErrorBoundaryState {
    const message = error instanceof Error ? error.message : String(error || '');
    return { hasError: true, errorMessage: message };
  }

  componentDidCatch(error: unknown, info: React.ErrorInfo): void {
    console.error('SkillPreviewDrawer render error:', error, info.componentStack);
  }

  componentDidUpdate(prevProps: SkillPreviewErrorBoundaryInnerProps): void {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false, errorMessage: '' });
    }
  }

  private handleRetry = (): void => {
    this.setState({ hasError: false, errorMessage: '' });
  };

  render(): React.ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div
        className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center"
        data-testid="skill-preview-error-boundary"
      >
        <div className="flex size-10 items-center justify-center rounded-full bg-destructive-tint text-destructive">
          <AlertTriangle className="size-5" aria-hidden="true" />
        </div>
        <div className="max-w-md space-y-1">
          <h3 className="text-label-lg font-semibold text-foreground">{this.props.title}</h3>
          <p className="text-caption text-secondary">{this.props.description}</p>
          {this.state.errorMessage && (
            <p className="mt-2 rounded border border-subtle bg-sunken px-2.5 py-1.5 font-mono text-caption text-tertiary break-all">
              {this.state.errorMessage}
            </p>
          )}
        </div>
        <div className="mt-1 flex items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="primary"
            onClick={this.handleRetry}
            data-testid="skill-preview-error-retry-btn"
          >
            <RotateCcw className="size-3.5" />
            <span>{this.props.retryLabel}</span>
          </Button>
          {this.props.onClose && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={this.props.onClose}
              data-testid="skill-preview-error-close-btn"
            >
              <X className="size-3.5" />
              <span>{this.props.closeLabel}</span>
            </Button>
          )}
        </div>
      </div>
    );
  }
}

export interface SkillPreviewErrorBoundaryProps {
  children: React.ReactNode;
  resetKey?: string | null;
  onClose?: () => void;
}

export const SkillPreviewErrorBoundary: React.FC<SkillPreviewErrorBoundaryProps> = ({
  children,
  resetKey,
  onClose,
}) => {
  const t = useT('app');
  return (
    <SkillPreviewErrorBoundaryInner
      resetKey={resetKey}
      onClose={onClose}
      title={t('aiSkills.preview-error-title')}
      description={t('aiSkills.preview-error-description')}
      retryLabel={t('aiSkills.preview-error-retry')}
      closeLabel={t('syncModeChoiceModal.close')}
    >
      {children}
    </SkillPreviewErrorBoundaryInner>
  );
};
