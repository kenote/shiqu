import { getLanguage, tr } from "./i18n/index.js";import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.js';
import './index.css';

document.documentElement.lang = getLanguage() === 'en' ? 'en' : 'zh-CN';
document.title = getLanguage() === 'en' ? 'Shiqu' : '石渠';

const container = document.getElementById('root');
if (!container) throw new Error(tr("#root 不存在"));

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>
);