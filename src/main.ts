/// <reference types="vite/client" />
import { mountNightcodexApp } from './scenes/index';

const appHandle = mountNightcodexApp(document.getElementById('app'));

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    appHandle?.destroy();
  });
}
