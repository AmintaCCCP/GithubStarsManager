export interface VersionInfo {
  number: string;
  releaseDate: string;
  changelog: string[];
  downloadUrl: string;
}

import { PROJECT_REPO_URL } from '../constants/project';
import { version } from '../../package.json';
import { logger } from './logger';

const REPO_OWNER = PROJECT_REPO_URL.split('/').slice(-2).join('/');
const VERSION_INFO_URL = `https://raw.githubusercontent.com/${REPO_OWNER}/main/versions/version-info.xml`;

export interface UpdateCheckResult {
  hasUpdate: boolean;
  currentVersion: string;
  latestVersion?: VersionInfo;
}

export type UpdateCheckErrorCode = 'NETWORK_ERROR' | 'HTTP_ERROR' | 'PARSE_ERROR';

export class UpdateCheckError extends Error {
  readonly code: UpdateCheckErrorCode;
  readonly status?: number;

  constructor(
    code: UpdateCheckErrorCode,
    message: string,
    options?: { status?: number; cause?: unknown },
  ) {
    super(message);
    this.name = 'UpdateCheckError';
    this.code = code;
    this.status = options?.status;
    if (options?.cause !== undefined) {
      this.cause = options.cause;
    }
  }
}

export const isUpdateCheckError = (error: unknown): error is UpdateCheckError =>
  error instanceof UpdateCheckError ||
  (typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    ((error as { code?: unknown }).code === 'NETWORK_ERROR' ||
      (error as { code?: unknown }).code === 'HTTP_ERROR' ||
      (error as { code?: unknown }).code === 'PARSE_ERROR'));

export class UpdateService {
  private static readonly REPO_URL = VERSION_INFO_URL;

  private static getCurrentVersion(): string {
    return version;
  }

  static async checkForUpdates(): Promise<UpdateCheckResult> {
    const currentVersion = this.getCurrentVersion();

    try {
      let response: Response;
      try {
        response = await fetch(this.REPO_URL);
      } catch (fetchError) {
        throw new UpdateCheckError('NETWORK_ERROR', 'Failed to reach update server', {
          cause: fetchError,
        });
      }

      if (!response.ok) {
        throw new UpdateCheckError(
          'HTTP_ERROR',
          `Update server returned status ${response.status}`,
          {
            status: response.status,
          },
        );
      }

      let xmlText: string;
      try {
        xmlText = await response.text();
      } catch (readError) {
        throw new UpdateCheckError('NETWORK_ERROR', 'Failed to read update response', {
          cause: readError,
        });
      }

      const versions = this.parseVersionXML(xmlText);

      if (versions.length === 0) {
        return {
          hasUpdate: false,
          currentVersion,
        };
      }

      // 获取最新版本（假设XML中版本按时间排序，最后一个是最新的）
      const latestVersion = versions[versions.length - 1];
      const hasUpdate = this.compareVersions(currentVersion, latestVersion.number) < 0;

      return {
        hasUpdate,
        currentVersion,
        latestVersion: hasUpdate ? latestVersion : undefined,
      };
    } catch (error) {
      const typedError = isUpdateCheckError(error)
        ? error
        : new UpdateCheckError('NETWORK_ERROR', 'Update check failed', { cause: error });
      logger.error('update', 'Update check failed', typedError);
      throw typedError;
    }
  }

  private static parseVersionXML(xmlText: string): VersionInfo[] {
    const parser = new DOMParser();
    const xmlDoc = parser.parseFromString(xmlText, 'text/xml');

    // 检查解析错误
    const parseError = xmlDoc.querySelector('parsererror');
    if (parseError) {
      throw new UpdateCheckError('PARSE_ERROR', 'Failed to parse update version XML');
    }

    const versions: VersionInfo[] = [];
    const versionNodes = xmlDoc.querySelectorAll('version');

    versionNodes.forEach((versionNode) => {
      const number = versionNode.querySelector('number')?.textContent?.trim();
      const releaseDate = versionNode.querySelector('releaseDate')?.textContent?.trim();
      const downloadUrl = versionNode.querySelector('downloadUrl')?.textContent?.trim();

      if (!number || !releaseDate || !downloadUrl) {
        return; // 跳过不完整的版本信息
      }

      const changelog: string[] = [];
      const changelogItems = versionNode.querySelectorAll('changelog item');
      changelogItems.forEach((item) => {
        const text = item.textContent?.trim();
        if (text) {
          changelog.push(text);
        }
      });

      versions.push({
        number,
        releaseDate,
        changelog,
        downloadUrl,
      });
    });

    return versions;
  }

  private static compareVersions(version1: string, version2: string): number {
    const v1Parts = version1.split('.').map(Number);
    const v2Parts = version2.split('.').map(Number);

    const maxLength = Math.max(v1Parts.length, v2Parts.length);

    for (let i = 0; i < maxLength; i++) {
      const v1Part = v1Parts[i] || 0;
      const v2Part = v2Parts[i] || 0;

      if (v1Part < v2Part) return -1;
      if (v1Part > v2Part) return 1;
    }

    return 0;
  }

  static openDownloadUrl(url: string): void {
    const newWindow = window.open(url, '_blank', 'noopener,noreferrer');
    if (newWindow) {
      newWindow.opener = null;
    }
  }
}
