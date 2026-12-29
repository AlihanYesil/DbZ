import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { lang } from './i18n'
import { rpc } from './lib/rpc'

// WebView2'nin Ctrl+R / F5 sayfa yenilemesini ve Ctrl+S "sayfayı kaydet" penceresini engelle (açık sekmeler ve yazılan sorgu kaybolmasın).
// (yenilemede açık sekmeler ve yazılan sorgu kaybolur). SQL editörü bu tuşları kendisi işler; orada defaultPrevented olursa kısayol çalışmaz.
window.addEventListener(
  'keydown',
  (e) => {
    const reserved = e.key === 'F5' || ((e.ctrlKey || e.metaKey) && ['r', 's'].includes(e.key.toLowerCase()))
    if (reserved && !(e.target as HTMLElement).closest?.('.cm-content')) e.preventDefault()
  },
  true
)

// büyük harf dönüşümü (İ / I) ve ekran okuyucu için sayfa dili; C# mesajları da aynı dilde döner
document.documentElement.lang = lang
rpc('app.setLanguage', { language: lang }).catch(() => {})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
)
