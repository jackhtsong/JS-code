import React from 'react';
import ReactDOM from 'react-dom/client';
import '@xterm/xterm/css/xterm.css';
import './index.css';
import { App } from './App';
import { createModuleApi, ModuleApiProvider } from './core';

const moduleApi = createModuleApi(window.jscode);

// Platform classes drive the per-OS styling in index.css (title bar layout, backdrop fallback).
document.documentElement.classList.add(
  `platform-${window.jscode.platform}`,
  `backdrop-${window.jscode.backdrop}`
);

// Dropping a file anywhere the app doesn't handle it would navigate the window to that file.
// Cancel external file drops globally; in-app pane drags use a custom MIME type and are unaffected.
const isFileDrag = (e: DragEvent) => Boolean(e.dataTransfer?.types.includes('Files'));
window.addEventListener('dragover', (e) => {
  if (isFileDrag(e)) e.preventDefault();
});
window.addEventListener('drop', (e) => {
  if (isFileDrag(e)) e.preventDefault();
});

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ModuleApiProvider api={moduleApi}>
      <App />
    </ModuleApiProvider>
  </React.StrictMode>
);
