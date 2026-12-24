/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_BACKEND_AUTO_DETECT?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
