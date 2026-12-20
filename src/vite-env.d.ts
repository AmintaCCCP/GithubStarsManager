/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_MERMAID_RUNTIME_URL?: string;
  readonly VITE_BACKEND_AUTO_DETECT?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
