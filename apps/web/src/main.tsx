import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { AppViewport } from './AppViewport';
import './styles.css';
import './table.css';
import './playing-table.css';
import './jinling-table.css';
import './immersive-table.css';
import './jinling-lobby.css';

createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <AppViewport>
      <App />
    </AppViewport>
  </StrictMode>,
);
