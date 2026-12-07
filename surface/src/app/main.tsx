import {createRoot} from 'react-dom/client';
import {App} from './App.tsx';
import '../canvas/tokens.css';
import '../canvas/canvas.css';
import '../canvas/cockpit.css';

const root = document.getElementById('root');
if (!root) throw new Error('the canvas has no #root element');
createRoot(root).render(<App />);
