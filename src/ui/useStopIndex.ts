import { useEffect } from 'react';
import { create } from 'zustand';
import type { StopSearch } from '../core/stops';
import { stopSearch } from '../io/stops';

/** The bundled stop index, one for every screen; `failed` until `load` gets it after all. */
export const useStops = create<{
  index: StopSearch | null;
  failed: boolean;
  load: () => void;
}>()((set) => ({
  index: null,
  failed: false,
  load: () => {
    set({ failed: false });
    stopSearch().then(
      (index) => set({ index, failed: false }),
      () => set({ failed: true }),
    );
  },
}));

/** The bundled stop index once loaded (null until then). */
export function useStopIndex() {
  const index = useStops((s) => s.index);
  useEffect(() => {
    if (!index) useStops.getState().load();
  }, [index]);
  return index;
}
