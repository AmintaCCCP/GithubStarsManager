import * as React from 'react';
import { useState } from 'react';
import { cn } from '../../lib/utils';

export interface AvatarProps {
  src?: string | null;
  alt?: string;
  /** Used to derive the monogram initial when `alt` is empty or decorative. */
  fallbackName?: string;
  className?: string;
  fallbackClassName?: string;
  fallbackTestId?: string;
  loading?: 'lazy' | 'eager';
}

function getMonogramInitial(fallbackName?: string, alt?: string): string {
  const candidate = (fallbackName || alt || '?').trim();
  return candidate.charAt(0).toUpperCase() || '?';
}

export const Avatar: React.FC<AvatarProps> = ({
  src,
  alt = '',
  fallbackName,
  className,
  fallbackClassName,
  fallbackTestId,
  loading,
}) => {
  const normalizedSrc = src?.trim() || '';
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const showImage = Boolean(normalizedSrc) && failedSrc !== normalizedSrc;

  if (showImage) {
    return (
      <img
        src={normalizedSrc}
        alt={alt}
        loading={loading}
        className={cn('shrink-0 object-cover', className)}
        onError={() => setFailedSrc(normalizedSrc)}
      />
    );
  }

  return (
    <span
      aria-hidden="true"
      data-slot="avatar-fallback"
      data-testid={fallbackTestId}
      className={cn(
        'inline-flex shrink-0 select-none items-center justify-center border border-subtle bg-fill-hover text-caption font-semibold text-secondary',
        className,
        fallbackClassName,
      )}
    >
      {getMonogramInitial(fallbackName, alt)}
    </span>
  );
};
