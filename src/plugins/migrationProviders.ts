import type { Repository } from '../types';

export interface MigrationImportItem {
  fullName: string;
  url: string;
  description?: string;
  tags: string[];
  category?: string;
  note?: string;
  starredAt?: string;
  language?: string;
  stargazersCount?: number;
}

export interface MigrationImportResult {
  sourceId: string;
  sourceName: string;
  items: MigrationImportItem[];
  warnings: string[];
  ignoredCount: number;
}

export interface MigrationImportProvider {
  id: string;
  name: string;
  extensions: string[];
  /**
   * Returns a confidence score in [0, 100]. 0 means this provider cannot parse the input.
   */
  detect: (content: string, fileName: string) => number;
  parse: (content: string, fileName: string) => MigrationImportResult;
}

export type MarkdownExportLayout = 'table' | 'grouped';

export interface MigrationExportOptions {
  markdownLayout?: MarkdownExportLayout;
  includeAiSummary?: boolean;
  includeNotes?: boolean;
  includeTags?: boolean;
}

export interface MigrationExportResult {
  content: string;
  fileName: string;
  mimeType: string;
}

export interface MigrationExportProvider {
  id: string;
  name: string;
  extension: string;
  mimeType: string;
  exportRepositories: (
    repositories: readonly Repository[],
    options?: MigrationExportOptions,
  ) => MigrationExportResult;
}

class MigrationProviderRegistry {
  private readonly importProviders = new Map<string, MigrationImportProvider>();
  private readonly exportProviders = new Map<string, MigrationExportProvider>();
  private readonly listeners = new Set<() => void>();

  private notifyListeners(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  registerImportProvider(provider: MigrationImportProvider): () => void {
    this.importProviders.set(provider.id, provider);
    this.notifyListeners();
    return () => {
      if (this.importProviders.get(provider.id) === provider) {
        this.importProviders.delete(provider.id);
        this.notifyListeners();
      }
    };
  }

  unregisterImportProvider(id: string): void {
    if (this.importProviders.delete(id)) {
      this.notifyListeners();
    }
  }

  getImportProviders(): MigrationImportProvider[] {
    return Array.from(this.importProviders.values());
  }

  getImportProvider(id: string): MigrationImportProvider | undefined {
    return this.importProviders.get(id);
  }

  detectImportProvider(
    content: string,
    fileName: string,
  ): { provider: MigrationImportProvider; score: number } | null {
    let best: { provider: MigrationImportProvider; score: number } | null = null;
    for (const provider of this.importProviders.values()) {
      let score = 0;
      try {
        score = provider.detect(content, fileName);
      } catch {
        score = 0;
      }
      if (score > 0 && (!best || score > best.score)) {
        best = { provider, score };
      }
    }
    return best;
  }

  registerExportProvider(provider: MigrationExportProvider): () => void {
    this.exportProviders.set(provider.id, provider);
    this.notifyListeners();
    return () => {
      if (this.exportProviders.get(provider.id) === provider) {
        this.exportProviders.delete(provider.id);
        this.notifyListeners();
      }
    };
  }

  unregisterExportProvider(id: string): void {
    if (this.exportProviders.delete(id)) {
      this.notifyListeners();
    }
  }

  getExportProviders(): MigrationExportProvider[] {
    return Array.from(this.exportProviders.values());
  }

  getExportProvider(id: string): MigrationExportProvider | undefined {
    return this.exportProviders.get(id);
  }
}

export const migrationProviderRegistry = new MigrationProviderRegistry();
