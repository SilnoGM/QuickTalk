import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import Ball from './Ball';
import './styles.css';

const ballMode = new URLSearchParams(window.location.search).get('mode') === 'ball';
if (ballMode) document.documentElement.classList.add('ball-mode');

createRoot(document.getElementById('root')!).render(
  <StrictMode>{ballMode ? <Ball /> : <App />}</StrictMode>
);
