import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { resolve } from './shell/routes'

// Which tool's look the page takes, before anything is drawn.
document.documentElement.dataset.tool = resolve(location.pathname, location.hash).id

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
