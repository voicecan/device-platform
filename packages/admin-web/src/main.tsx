import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.js';
import { initialLocale, saveLocale } from './i18n.js';
import './style.css';
import './recording-workspace.css';

const root = document.getElementById('root');
if (!root) throw new Error('Admin root element is missing');
saveLocale(initialLocale());
createRoot(root).render(<StrictMode><App /></StrictMode>);
