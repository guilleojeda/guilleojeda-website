import { createRoot } from 'react-dom/client';
import App from './App';
import './styles.css';

const container = document.getElementById('taskonomics-root');

if (!container) {
  throw new Error('Missing #taskonomics-root element in Taskonomics page');
}

createRoot(container).render(<App />);
