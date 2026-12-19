import React, { createContext, useContext } from 'react';
import type { ModuleApi } from './api';

const ModuleApiContext = createContext<ModuleApi | null>(null);

export const ModuleApiProvider: React.FC<{
  api: ModuleApi;
  children: React.ReactNode;
}> = ({ api, children }) => (
  <ModuleApiContext.Provider value={api}>{children}</ModuleApiContext.Provider>
);

export function useModuleApi(): ModuleApi {
  const api = useContext(ModuleApiContext);
  if (!api) {
    throw new Error('useModuleApi must be used inside a ModuleApiProvider');
  }
  return api;
}
