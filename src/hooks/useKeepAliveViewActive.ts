import { createContext, useContext } from 'react';

/**
 * Whether a kept-alive top-level view is currently active. Inactive views stay
 * mounted (hidden + inert) so they must not react to global events or mutate
 * shared window state while another view is visible. Defaults to true outside
 * the App keep-alive shell (e.g., modal usage or unit tests).
 */
export const KeepAliveViewActiveContext = createContext(true);

export const useKeepAliveViewActive = (): boolean => useContext(KeepAliveViewActiveContext);
