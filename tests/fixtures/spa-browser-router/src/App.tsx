import { BrowserRouter } from 'react-router-dom';
export const App = () => <BrowserRouter basename={import.meta.env.BASE_URL} />;
