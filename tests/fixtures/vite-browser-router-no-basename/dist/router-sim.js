// Simulates BrowserRouter without basename: only matches "/" and renders 404 at "/<repo>/"
const root = document.getElementById('root');
if (window.location.pathname === '/') {
  root.innerHTML = '<h1>Ana Sayfa</h1>';
} else {
  root.setAttribute('data-not-found', 'true');
  root.innerHTML = '<h1>404 - Sayfa Bulunamadı</h1>';
}
