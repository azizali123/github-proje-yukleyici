import { BrowserRouter, Routes, Route } from 'react-router-dom';
export function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<h1>Ana Sayfa</h1>} />
        <Route path="*" element={<h1>404 Sayfa Bulunamadı</h1>} />
      </Routes>
    </BrowserRouter>
  );
}
