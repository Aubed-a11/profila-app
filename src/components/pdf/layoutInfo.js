import { useSyncExternalStore } from 'react';

// Dernière mise en page connue (renseignée par l'aperçu) : permet à l'assistant
// et à l'analyse ATS de connaître le nombre de pages sans régénérer le PDF.
let info = null;
const listeners = new Set();

export function setLayoutInfo(next) {
  if (info?.pages === next?.pages && info?.fitted === next?.fitted) return;
  info = next;
  listeners.forEach((fn) => fn());
}

export function getLayoutInfo() {
  return info;
}

const subscribe = (fn) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};

export function useLayoutInfo() {
  return useSyncExternalStore(subscribe, getLayoutInfo, getLayoutInfo);
}
