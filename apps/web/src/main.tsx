import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import './fonts.css';
import './styles.css';
import './sidebar.css';
import './messages.css';
import './titlebar.css';
import { installDialogOutsideDismiss } from './outsideDismiss.ts';
import { TitleBar, installFrame } from './TitleBar.tsx';
import { DialogHost } from './dialogs.tsx';
import { MadsTheme } from './ui/theme.tsx';

installDialogOutsideDismiss(document);   // MADS-061
installFrame();

createRoot(document.getElementById('root')!).render(<MadsTheme><TitleBar /><App /><DialogHost /></MadsTheme>);
