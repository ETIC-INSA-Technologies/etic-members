import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
// Tailwind et @etic-insa/ui : la seule feuille de style de l'interface.
// Les polices Geist viennent de la feuille de la bibliothèque, embarquées dans le build (servies
// par la même origine : `font-src 'self'` suffit).
import './tailwind.css'
import App from './App.tsx'
import { ErrorBoundary } from './components/ErrorBoundary'

// Le boundary de racine : il rattrape ce qui casserait le Layout ou les fournisseurs eux-mêmes
// (le boundary par page, lui, vit sous le Layout). Sans lui, une telle erreur vide le DOM.
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary scope="l'application">
      <App />
    </ErrorBoundary>
  </StrictMode>,
)
