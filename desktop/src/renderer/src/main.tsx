import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import Ball from './Ball';
import FileManager from './FileManager';
import { PromptProvider } from './PromptDialog';
import './styles.css';

const mode = new URLSearchParams(window.location.search).get('mode');
if (mode === 'ball') document.documentElement.classList.add('ball-mode');
if (mode === 'files') document.documentElement.classList.add('files-mode');

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {mode === 'ball' ? (
      <Ball />
    ) : mode === 'files' ? (
      <PromptProvider>
        <FileManager />
      </PromptProvider>
    ) : (
      <App />
    )}
  </StrictMode>
);
