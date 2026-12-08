import { useEffect, useSyncExternalStore } from 'react'
import './App.css'
import HomePage from './pages/HomePage'
import KitchenPage from './pages/KitchenPage'
import RecipaticoPage from './pages/RecipaticoPage'
import OffMenuPage from './pages/OffMenuPage'

const titles = {
  home: 'All experiences',
  kitchen: 'Domestic Bliss',
  recipatico: 'Recipatico',
  'off-menu': 'Off Menu',
}

function subscribeToNavigation(onChange: () => void) {
  window.addEventListener('hashchange', onChange)
  return () => window.removeEventListener('hashchange', onChange)
}

function getCurrentPage(): keyof typeof titles {
  if (window.location.hash === '#/kitchen') return 'kitchen'
  if (['#/recipatico', '#/contexto'].includes(window.location.hash)) return 'recipatico'
  if (window.location.hash === '#/off-menu') return 'off-menu'
  return 'home'
}

export default function App() {
  const page = useSyncExternalStore(
    subscribeToNavigation,
    getCurrentPage,
    () => 'home' as const,
  )

  useEffect(() => {
    document.title = titles[page] + ' | Ingredient'
    window.scrollTo(0, 0)
    document.querySelector<HTMLElement>('main')?.focus({ preventScroll: true })
  }, [page])

  if (page === 'kitchen') return <KitchenPage />
  if (page === 'recipatico') return <RecipaticoPage />
  if (page === 'off-menu') return <OffMenuPage />
  return <HomePage />
}