import { createRoot } from 'react-dom/client';
import App from './App';
import './styles.css';

// 本地浏览器视觉验收模式：
// ?demo=1[&theme=dark][&lang=en|zh][&mode=solid][&state=empty|limit|multi|restored|incompatible|no-gradient]
const params = new URLSearchParams(window.location.search);
if (params.get('demo') === '1') {
  const root = document.documentElement;
  root.dataset.demo = 'true';
  const theme = params.get('theme');
  if (theme === 'dark' || theme === 'light') root.dataset.theme = theme;
}
const lang = params.get('lang');
if (lang === 'zh' || lang === 'en') {
  document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en';
}

const container = document.getElementById('root');
if (container) {
  createRoot(container).render(<App />);
}
