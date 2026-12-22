import { getCurrentAppLanguage } from '../i18n/index';
import { translateBackendErrorCode } from './userFacingError';

export function translateBackendError(code: string | undefined, fallback: string): string {
  return translateBackendErrorCode(code, getCurrentAppLanguage()) ?? fallback;
}

