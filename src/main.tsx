import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { createBrowserRouter } from 'react-router'
import { RouterProvider } from 'react-router/dom'
import { watchDevicePixel } from './lib/device-pixel'
import { watchTheme } from './lib/theme'
import { routes } from './routes'
import './index.css'

watchTheme()
watchDevicePixel()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <RouterProvider router={createBrowserRouter(routes)} />
  </StrictMode>
)
